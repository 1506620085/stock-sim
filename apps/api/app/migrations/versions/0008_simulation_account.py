"""Persist simulation balances and settlement receipts."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0008_simulation_account"
down_revision = "0007_database_comments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    account = op.create_table(
        "simulation_account",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("starting_cash", sa.Numeric(24, 8), nullable=False),
        sa.Column("settled_cash", sa.Numeric(24, 8), nullable=False),
        sa.Column("reset_offset", sa.Numeric(24, 8), nullable=False),
        sa.Column("retained_pnl", sa.Numeric(24, 8), nullable=False),
        sa.Column("initialized", sa.Boolean, nullable=False),
    )
    op.bulk_insert(account, [dict(id=1, starting_cash=100000, settled_cash=0,
                                  reset_offset=0, retained_pnl=0, initialized=False)])
    op.create_table(
        "settlements",
        sa.Column("operation_id", sa.String(64), primary_key=True),
        sa.Column("session_id", sa.BigInteger, nullable=False),
        sa.Column("amount", sa.Numeric(24, 8), nullable=False),
        sa.Column("result", JSONB, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("settlements")
    op.drop_table("simulation_account")
