"""Run from apps/api with python -m uvicorn qa_server:app --app-dir tests --port 18001."""
from app.core.database import engine
from app.main import app

if not (engine.url.database or "").startswith("stock_sim_qa_"):
    raise RuntimeError("QA requires a dedicated stock_sim_qa_* database")


@app.get("/api/qa/isolated")
def isolated():
    return {"isolated": True}
