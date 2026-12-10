-- Paginação server-side para as listagens administrativas (get_admin_licenses e get_admin_tickets).
-- Aplicar uma vez no SQL Editor ou via apply_migration. Não reexecutar schema.sql inteiro.

-- ---------------------------------------------------------------------------
-- 1) get_admin_licenses com p_limit, p_offset e total_count
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_licenses();
DROP FUNCTION IF EXISTS public.get_admin_licenses(INTEGER, INTEGER);
CREATE OR REPLACE FUNCTION public.get_admin_licenses(
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    user_email TEXT,
    payment_date DATE,
    classes_amount INTEGER,
    value_paid NUMERIC,
    payment_method TEXT,
    payment_status TEXT,
    valid_until DATE,
    receipt_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE,
    schedule_id UUID,
    schedule_name TEXT,
    total_count BIGINT
) AS $$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
    v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem acessar esta função.';
    END IF;

    RETURN QUERY
    SELECT
        l.id,
        l.user_id,
        u.email::TEXT AS user_email,
        l.payment_date,
        l.classes_amount,
        l.value_paid,
        l.payment_method,
        l.payment_status,
        l.valid_until,
        l.receipt_url,
        l.created_at,
        l.schedule_id,
        s.name AS schedule_name,
        COUNT(*) OVER() AS total_count
    FROM public.licenses l
    LEFT JOIN auth.users u ON u.id = l.user_id
    LEFT JOIN public.schedules s ON s.id = l.schedule_id
    ORDER BY l.created_at DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 2) get_admin_tickets com p_limit, p_offset e total_count
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_tickets();
DROP FUNCTION IF EXISTS public.get_admin_tickets(INTEGER, INTEGER);
CREATE OR REPLACE FUNCTION public.get_admin_tickets(
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    user_email TEXT,
    subject TEXT,
    description TEXT,
    image_url TEXT,
    status TEXT,
    created_at TIMESTAMP WITH TIME ZONE,
    total_count BIGINT
) AS $$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
    v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem acessar esta função.';
    END IF;

    RETURN QUERY
    SELECT
        t.id,
        t.user_id,
        u.email::TEXT AS user_email,
        t.subject,
        t.description,
        t.image_url,
        t.status,
        t.created_at,
        COUNT(*) OVER() AS total_count
    FROM public.tickets t
    LEFT JOIN auth.users u ON u.id = t.user_id
    ORDER BY t.created_at DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 3) Grants restritos a authenticated
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'get_admin_licenses(integer, integer)',
        'get_admin_tickets(integer, integer)'
    ]
    LOOP
        BEGIN
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', fn);
        EXCEPTION WHEN undefined_function THEN
            NULL;
        END;
        BEGIN
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM anon', fn);
        EXCEPTION WHEN undefined_object OR undefined_function THEN
            NULL;
        END;
        BEGIN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', fn);
        EXCEPTION WHEN undefined_function THEN
            NULL;
        END;
    END LOOP;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0010_admin_pagination')
ON CONFLICT (version) DO NOTHING;
