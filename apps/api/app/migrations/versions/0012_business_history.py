"""Account-scoped replay, durable journal and recoverable note revisions."""
from alembic import op

revision = "0012_business_history"
down_revision = "0011_session_organization"
branch_labels = depends_on = None

SCOPED = ("replay_sessions", "trades", "trade_reviews", "settlements")
TRACKED = ("trades", "simulation_account", "journal_entries", "trading_rules")


def upgrade():
    op.execute("ALTER TABLE simulation_account ADD COLUMN name varchar(48) NOT NULL DEFAULT '默认账户'")
    op.execute("CREATE UNIQUE INDEX account_name ON simulation_account(name)")
    op.execute("CREATE SEQUENCE replay_account_seq START WITH 2")
    for table in SCOPED:
        op.execute(f"ALTER TABLE {table} ADD COLUMN account_id int NOT NULL DEFAULT 1 REFERENCES simulation_account(id)")
        op.execute(f"CREATE INDEX ix_{table}_account ON {table}(account_id)")
    op.execute("""
        CREATE TABLE business_history (
          id bigserial PRIMARY KEY, batch bigint DEFAULT txid_current(), created_at timestamptz DEFAULT now(),
          entity text NOT NULL, item_id bigint NOT NULL, action text NOT NULL,
          account_id int, session_id bigint, old_row jsonb, new_row jsonb,
          delta numeric NOT NULL DEFAULT 0, restored_at timestamptz
        )
    """)
    op.execute("CREATE INDEX history_item ON business_history(entity,item_id,id DESC)")
    op.execute("CREATE INDEX history_account ON business_history(account_id,session_id,id DESC)")
    op.execute("""
        CREATE FUNCTION row_cash(kind text, r jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
          SELECT CASE WHEN r IS NULL THEN 0 WHEN kind='trades' THEN
             (CASE r->>'side' WHEN 'buy' THEN -1 ELSE 1 END)
               * (r->>'price')::numeric * (r->>'quantity')::numeric - (r->>'fee')::numeric
            WHEN kind='simulation_account' THEN
             (r->>'starting_cash')::numeric + (r->>'settled_cash')::numeric + (r->>'reset_offset')::numeric
            ELSE 0 END
        $$
    """)
    op.execute("""
        CREATE FUNCTION record_business_change() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE
          a jsonb; b jsonb; r jsonb; operation text;
        BEGIN
          IF TG_OP <> 'INSERT' THEN a := to_jsonb(OLD); END IF;
          IF TG_OP <> 'DELETE' THEN b := to_jsonb(NEW); END IF;
          IF TG_OP='UPDATE' AND (a-'updated_at') = (b-'updated_at') THEN RETURN NULL; END IF;
          r := coalesce(b,a);
          operation := coalesce(nullif(current_setting('stock_sim.operation',true),''), TG_OP);
          INSERT INTO business_history(entity,item_id,action,account_id,session_id,old_row,new_row,delta)
            VALUES(TG_TABLE_NAME,(r->>'id')::bigint,operation,
             CASE WHEN TG_TABLE_NAME='simulation_account' THEN (r->>'id')::int ELSE (r->>'account_id')::int END,
             (r->>'session_id')::bigint,a,b,row_cash(TG_TABLE_NAME,b)-row_cash(TG_TABLE_NAME,a));
          RETURN NULL;
        END $$
    """)
    for table in TRACKED:
        op.execute(f"""CREATE TRIGGER track_change AFTER INSERT OR UPDATE OR DELETE ON {table}
                       FOR EACH ROW EXECUTE FUNCTION record_business_change()""")
    for table, owner, sid in (("simulation_account", "id", "NULL"), ("trades", "account_id", "session_id")):
        op.execute(f"""INSERT INTO business_history(entity,item_id,action,account_id,session_id,new_row,delta)
                       SELECT '{table}',id,'OPENING',{owner},{sid},to_jsonb(t),row_cash('{table}',to_jsonb(t))
                       FROM {table} t ORDER BY id""")
    op.execute("""CREATE TABLE daily_assets (
        account_id int, session_id bigint, day date, cash numeric, market_value numeric,
        equity numeric, captured_at timestamptz DEFAULT now(), PRIMARY KEY(account_id,session_id,day))""")
    op.execute("""CREATE TABLE risk_plans (
        session_id bigint PRIMARY KEY REFERENCES replay_sessions(id) ON DELETE CASCADE,
        max_position numeric, max_loss numeric, stop numeric, target numeric,
        rule_id bigint REFERENCES trading_rules(id) ON DELETE SET NULL)""")
    op.execute("""CREATE TABLE trade_marks (
        trade_id bigint PRIMARY KEY REFERENCES trades(id) ON DELETE CASCADE,
        rule_id bigint REFERENCES trading_rules(id) ON DELETE SET NULL, violation text DEFAULT '')""")
    op.execute("""CREATE TABLE training_errors (
        run_id bigint REFERENCES training_runs(id) ON DELETE CASCADE, day int, reason text,
        PRIMARY KEY(run_id, day))""")
    op.execute("""CREATE TABLE market_sync_log (
        id bigserial PRIMARY KEY, symbol text, created_at timestamptz DEFAULT now(),
        message text, success boolean, written int)""")
    op.execute("""CREATE TABLE benchmark_close (day date PRIMARY KEY, price numeric NOT NULL)""")
    op.execute("CREATE TABLE market_catalog(symbol text PRIMARY KEY,name text,kind text)")
    op.execute("CREATE TABLE market_calendar(day date PRIMARY KEY)")
    op.execute("""CREATE TABLE note_links(left_id bigint, right_id bigint,
        PRIMARY KEY(left_id,right_id), CHECK(left_id < right_id))""")
    op.execute("CREATE TABLE market_halts(symbol text,day date,PRIMARY KEY(symbol,day))")


def downgrade():
    op.execute("""DO $$ BEGIN IF EXISTS(SELECT FROM simulation_account WHERE id<>1) THEN
        RAISE EXCEPTION 'Multiple accounts exist. Downgrade would merge balances.'; END IF; END $$""")
    for table in TRACKED:
        op.execute(f"DROP TRIGGER track_change ON {table}")
    for table in ("market_catalog","market_calendar","market_halts","benchmark_close", "market_sync_log", "training_errors", "trade_marks",
                  "risk_plans", "daily_assets", "business_history"):
        op.drop_table(table)
    op.execute("DROP FUNCTION record_business_change()")
    op.execute("DROP FUNCTION row_cash(text,jsonb)")
    for table in SCOPED:
        op.drop_column(table, "account_id")
    op.execute("DROP SEQUENCE replay_account_seq")
    op.drop_column("simulation_account", "name")
    op.drop_table("note_links")
