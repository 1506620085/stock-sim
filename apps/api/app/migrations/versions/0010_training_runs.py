"""Store independent random training runs and their frozen market windows."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0010_training_runs"
down_revision = "0009_trade_request"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "training_runs",
        sa.Column("id", sa.BigInteger, primary_key=True, autoincrement=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("settings", JSONB, nullable=False),
        sa.Column("market", JSONB, nullable=False),
        sa.Column("decisions", JSONB, nullable=False),
        sa.Column("summary", JSONB, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    # Single-user installation: never lose an unfinished draw to a second tab.
    op.create_index("uq_training_active", "training_runs", ["status"], unique=True,
                    postgresql_where=sa.text("status = 'active'"))


def downgrade() -> None:
    op.drop_table("training_runs")
