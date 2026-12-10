-- Corrige o trigger handle_new_user() em auth.users:
-- public.profiles possui as colunas (id, email, role, created_at) — não existe coluna is_admin.
-- Aplicar uma vez via apply_migration / SQL Editor.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.profiles (id, email, role)
    VALUES (NEW.id, NEW.email, 'user')
    ON CONFLICT (id) DO UPDATE
    SET email = COALESCE(EXCLUDED.email, public.profiles.email);
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION public.handle_new_user() FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION public.handle_new_user() FROM authenticated';
    END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0011_fix_handle_new_user_profile_columns')
ON CONFLICT (version) DO NOTHING;
