from collections.abc import Generator

from sqlmodel import Session, create_engine
from fastapi import Header, HTTPException
from sqlalchemy import event
from sqlalchemy.orm import with_loader_criteria
from app.models.core import ReplaySession, Trade, TradeReview, Settlement, SimulationAccount

from app.core.config import get_settings

settings = get_settings()

engine = create_engine(
    settings.database_url,
    hide_parameters=True,
    pool_pre_ping=True,
)


def get_session(x_account_id: int = Header(1, ge=1)) -> Generator[Session, None, None]:
    yield from scoped_session(x_account_id)


def get_snapshot_session(x_account_id: int = Header(1, ge=1)) -> Generator[Session, None, None]:
    yield from scoped_session(x_account_id, snapshot=True)


def scoped_session(x_account_id: int, *, snapshot: bool = False) -> Generator[Session, None, None]:
    with Session(engine) as session:
        if snapshot and engine.dialect.name == "postgresql":
            conn = session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
            session.info["snapshot"] = conn.exec_driver_sql("SELECT txid_current_snapshot()::text").scalar_one()
        if x_account_id != 1 and not session.get(SimulationAccount, x_account_id):
            raise HTTPException(404, "模拟账户不存在，请切回默认账户")
        session.info["account_id"] = x_account_id
        scoped = (ReplaySession, Trade, TradeReview, Settlement)

        @event.listens_for(session, "do_orm_execute")
        def scope_reads(state):
            if state.is_select and state.is_orm_statement:
                state.statement = state.statement.options(*(
                    with_loader_criteria(model, model.account_id == x_account_id, include_aliases=True)
                    for model in scoped
                ))

        @event.listens_for(session, "before_flush")
        def scope_writes(db, *_):
            for row in db.new:
                if isinstance(row, scoped):
                    row.account_id = x_account_id

        yield session
