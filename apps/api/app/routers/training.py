from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.core.database import get_session
from app.models import TrainingRun
from app.models.core import utc_now
from app.schemas.training import Decision, TrainingDetail, TrainingList, TrainingOptions, TrainingSummary
from app.services.training import decide, new_run, training_detail


router = APIRouter(prefix="/api/training", tags=["training"])
PAGE_SIZE = 8
ACTIVE_CONFLICT = "已有进行中的训练，请刷新后继续该局，或提前结束后重新抽取。"


def _load(session: Session, run_id: int, *, lock: bool = False) -> TrainingRun:
    run = session.get(TrainingRun, run_id, with_for_update=lock, populate_existing=lock)
    if not run:
        raise HTTPException(404, "找不到该次训练。")
    return run


def _save(session: Session, run: TrainingRun) -> TrainingDetail:
    run.updated_at = utc_now()
    session.add(run)
    session.flush()
    detail = training_detail(run)
    # List queries read only this public projection, never the full market data or order log.
    run.summary = detail.model_dump(mode="json", include=set(TrainingSummary.model_fields))
    session.commit()
    return detail


@router.get("", response_model=TrainingList)
def list_runs(
    before: int | None = Query(default=None, gt=0),
    session: Session = Depends(get_session),
) -> TrainingList:
    active = session.exec(select(TrainingRun.summary).where(TrainingRun.status == "active")).first()
    query = select(TrainingRun.summary).where(TrainingRun.status != "active")
    if before is not None:
        query = query.where(TrainingRun.id < before)
    rows = session.exec(query.order_by(TrainingRun.id.desc()).limit(PAGE_SIZE + 1)).all()
    return TrainingList(
        active=active, history=rows[:PAGE_SIZE],
        next_cursor=rows[PAGE_SIZE - 1]["id"] if len(rows) > PAGE_SIZE else None,
    )


@router.post("", response_model=TrainingDetail, status_code=201)
def start_training(options: TrainingOptions, session: Session = Depends(get_session)) -> TrainingDetail:
    if session.exec(select(TrainingRun.id).where(TrainingRun.status == "active")).first() is not None:
        raise HTTPException(409, ACTIVE_CONFLICT)
    run = new_run(session, options)
    try:
        return _save(session, run)
    except IntegrityError as exc:
        session.rollback()
        if session.exec(select(TrainingRun.id).where(TrainingRun.status == "active")).first() is None:
            raise
        raise HTTPException(409, ACTIVE_CONFLICT) from exc


@router.get("/{run_id}", response_model=TrainingDetail)
def get_training(run_id: int, session: Session = Depends(get_session)) -> TrainingDetail:
    return training_detail(_load(session, run_id))


@router.post("/{run_id}/decisions", response_model=TrainingDetail)
def record_decision(run_id: int, decision: Decision, session: Session = Depends(get_session)) -> TrainingDetail:
    run = _load(session, run_id, lock=True)
    if not decide(run, decision):
        return training_detail(run)
    return _save(session, run)
