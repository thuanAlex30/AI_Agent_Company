-- Guest support tickets require an owning department, even without demo data.
INSERT INTO public.departments(code, name) VALUES ('cskh', 'Chăm sóc khách hàng')
ON CONFLICT(code) DO NOTHING;

-- Existing usage is final. Only newly reserved rows can be settled or released.
ALTER TABLE public.ai_token_usage_daily
  ADD COLUMN IF NOT EXISTS accounting_state text NOT NULL DEFAULT 'settled'
  CHECK (accounting_state IN ('reserved', 'settled', 'released'));

CREATE OR REPLACE FUNCTION public.agent_budget_reserve(
  p_day date, p_actor text, p_key text, p_model text, p_task text,
  p_input bigint, p_output bigint, p_limit bigint
) RETURNS TABLE(ok boolean, used numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_day IS DISTINCT FROM (statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     OR coalesce(length(p_actor), 0) NOT BETWEEN 1 AND 80
     OR coalesce(length(p_key), 0) NOT BETWEEN 1 AND 200
     OR coalesce(length(p_model), 0) NOT BETWEEN 1 AND 120
     OR coalesce(length(p_task), 0) NOT BETWEEN 1 AND 60
     OR coalesce(p_limit, 0) NOT BETWEEN 1 AND 9007199254740991
     OR coalesce(p_input, -1) < 0 OR coalesce(p_output, -1) < 0
     OR p_input::numeric + p_output < 1 THEN
    RAISE EXCEPTION 'Invalid AI token reservation' USING ERRCODE = '22023';
  END IF;
  -- A fresh snapshot after the per-day lock is essential to shared admission.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'AI quota requires read committed';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai-budget:' || p_actor), p_day - date '2000-01-01');
  SELECT coalesce(sum(total_tokens), 0) INTO used FROM public.ai_token_usage_daily
    WHERE usage_day = p_day AND actor_key = p_actor;
  ok := used + p_input + p_output <= p_limit;
  IF ok THEN
    INSERT INTO public.ai_token_usage_daily
      (usage_day, actor_key, request_key, model, task, input_tokens, output_tokens,
       total_tokens, estimated, accounting_state)
    VALUES (p_day, p_actor, p_key, p_model, p_task, p_input, p_output,
            p_input + p_output, true, 'reserved');
    used := used + p_input + p_output;
  END IF;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.agent_budget_settle(
  p_day date, p_actor text, p_key text, p_input bigint, p_output bigint,
  p_cost bigint, p_estimated boolean
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF coalesce(p_input, -1) < 0 OR coalesce(p_output, -1) < 0 OR coalesce(p_cost, -1) < 0
     OR p_estimated IS NULL OR p_input::numeric + p_output NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid AI token usage' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai-budget:' || p_actor), p_day - date '2000-01-01');
  UPDATE public.ai_token_usage_daily
     SET input_tokens = p_input, output_tokens = p_output, total_tokens = p_input + p_output,
         cost_millicents = p_cost, estimated = p_estimated, accounting_state = 'settled'
   WHERE usage_day = p_day AND actor_key = p_actor AND request_key = p_key
     AND accounting_state = 'reserved';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.agent_budget_release(p_day date, p_actor text, p_key text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.ai_token_usage_daily
     SET input_tokens = 0, output_tokens = 0, total_tokens = 0, accounting_state = 'released'
   WHERE usage_day = p_day AND actor_key = p_actor AND request_key = p_key
     AND accounting_state = 'reserved';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.agent_budget_reserve(date,text,text,text,text,bigint,bigint,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agent_budget_settle(date,text,text,bigint,bigint,bigint,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agent_budget_release(date,text,text) FROM PUBLIC;
