BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $$ BEGIN
 IF current_database() <> 'staging' AND current_database() !~ '^qa_[0-9]+$' THEN RAISE EXCEPTION 'wrong database'; END IF;
END $$;
LOCK TABLE audit_logs IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE shipping_snapshots (
 order_id text NOT NULL REFERENCES orders(id), version integer CHECK(version>0),
 payload jsonb NOT NULL, PRIMARY KEY(order_id,version)
);
CREATE FUNCTION capture_shipping() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE data jsonb; seq integer;
BEGIN
 data := (NEW.after_value #>> '{}')::jsonb;
 seq := (data #>> '{state,version}')::integer;
 IF seq IS DISTINCT FROM (SELECT coalesce(max(version),0)+1 FROM shipping_snapshots WHERE order_id=NEW.target_id)
 OR jsonb_typeof(data #> '{state,hold}') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'shipping conflict'; END IF;
 INSERT INTO shipping_snapshots VALUES (NEW.target_id,seq,data);
 RETURN NEW;
END $$;
INSERT INTO shipping_snapshots
 SELECT target_id,(data #>> '{state,version}')::integer,data FROM
 (SELECT target_id,(after_value #>> '{}')::jsonb data FROM audit_logs WHERE action='shipping_event' AND target_type='order') s;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM shipping_snapshots GROUP BY order_id HAVING count(*)<>max(version))
 OR EXISTS (SELECT 1 FROM shipping_snapshots WHERE jsonb_typeof(payload #> '{state,hold}') IS DISTINCT FROM 'boolean')
 THEN RAISE EXCEPTION 'invalid history'; END IF;
END $$;
CREATE TRIGGER capture_event AFTER INSERT ON audit_logs FOR EACH ROW
 WHEN (NEW.action='shipping_event' AND NEW.target_type='order') EXECUTE FUNCTION capture_shipping();
CREATE TABLE line_pending (
 order_id text PRIMARY KEY REFERENCES orders(id), payload jsonb, attempts int NOT NULL DEFAULT 0,
 due timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '12 hours',
 status text NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','sent','failed'))
);
CREATE INDEX line_due ON line_pending(due) WHERE status='waiting';
-- Private operator control, never exposed by the application.
CREATE TABLE cami_freeze(singleton boolean PRIMARY KEY CHECK(singleton), frozen boolean NOT NULL);
INSERT INTO cami_freeze VALUES(true,false);
CREATE FUNCTION check_cami_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (SELECT frozen FROM public.cami_freeze WHERE singleton FOR SHARE) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'CAMI_FROZEN'; END IF;
 RETURN NULL;
END $$;
DO $$ DECLARE t text;
BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('cami_freeze','_extra_migrations')
 LOOP
 EXECUTE format('CREATE TRIGGER cami_freeze_write BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.check_cami_freeze()',t);
 END LOOP;
END $$;
COMMIT;
