"""Organize replay sessions without changing their trades or balances."""
import sqlalchemy as sa
from alembic import op

revision = "0011_session_organization"
down_revision = "0010_training_runs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("replay_sessions", sa.Column("archived", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("replay_sessions", sa.Column("group_name", sa.String(40), server_default="", nullable=False))


def downgrade() -> None:
    op.drop_column("replay_sessions", "group_name")
    op.drop_column("replay_sessions", "archived")
