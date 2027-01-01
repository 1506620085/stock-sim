"""Cover ordered account history, notes pages and retired order IDs."""
from alembic import op

revision = "0013_query_indexes"
down_revision = "0012_business_history"
branch_labels = depends_on = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_index("ix_trade_account_order", "trades", ["account_id", "trade_date", "id"])
    op.create_index("ix_trade_session_order", "trades", ["session_id", "trade_date", "id"])
    op.create_index("ix_journal_page", "journal_entries", ["entry_date", "id"])
    op.create_index("ix_receipt_page", "settlements", ["account_id", "created_at", "operation_id"])
    op.execute("""
        CREATE INDEX ix_retired_request ON business_history
          (account_id, session_id, (old_row->>'request_id'))
        WHERE entity='trades' AND new_row IS NULL AND old_row->>'request_id' IS NOT NULL
    """)


def downgrade():
    for index in ("ix_retired_request", "ix_receipt_page", "ix_journal_page",
                  "ix_trade_session_order", "ix_trade_account_order"):
        op.drop_index(index)
