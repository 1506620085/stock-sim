"""Deduplicate trade submissions within a replay session."""
import sqlalchemy as sa
from alembic import op

revision = "0009_trade_request"
down_revision = "0008_simulation_account"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("trades", sa.Column("request_id", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_trade_request", "trades", ["session_id", "request_id"])


def downgrade() -> None:
    op.drop_constraint("uq_trade_request", "trades", type_="unique")
    op.drop_column("trades", "request_id")
