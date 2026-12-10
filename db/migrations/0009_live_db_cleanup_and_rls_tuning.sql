-- Limpeza de resquícios legados em produção, consolidação de RLS e ajuste de initplan:
-- 1) Remover triggers e funções legadas obsoletas/inseguras (check_user_is_admin, has_active_license, etc.)
-- 2) Remover policies legadas duplicadas ou permissivas (Notifications: All Own, Schedules: ... Own)
-- 3) Otimizar policies RLS com (select auth.uid()) e eliminar múltiplas policies permissivas por ação
-- 4) Revogar EXECUTE público/anon/authenticated de funções de trigger internas
-- Aplicar uma vez no SQL Editor ou via apply_migration. Não reexecutar schema.sql inteiro.

-- ---------------------------------------------------------------------------
-- 1) Remover triggers e funções legadas obsoletas
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS ensure_schedules_is_licensed_secure ON public.schedules;
DROP TRIGGER IF EXISTS audit_licenses ON public.licenses;
DROP TRIGGER IF EXISTS audit_tickets ON public.tickets;

DROP FUNCTION IF EXISTS public.prevent_is_licensed_update();
DROP FUNCTION IF EXISTS public.generate_audit_log();
DROP FUNCTION IF EXISTS public.check_user_is_admin(UUID);
DROP FUNCTION IF EXISTS public.has_active_license(UUID);
DROP FUNCTION IF EXISTS public.secure_delete_license(UUID);
DROP FUNCTION IF EXISTS public.get_pending_licenses_count();
DROP FUNCTION IF EXISTS public.protect_admin_field();

-- ---------------------------------------------------------------------------
-- 2) Remover policies legadas duplicadas / inseguras
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Notifications: All Own" ON public.notifications;

DROP POLICY IF EXISTS "Schedules: Select Own" ON public.schedules;
DROP POLICY IF EXISTS "Schedules: Select Own Trash" ON public.schedules;
DROP POLICY IF EXISTS "Schedules: Insert Own" ON public.schedules;
DROP POLICY IF EXISTS "Schedules: Update Own" ON public.schedules;
DROP POLICY IF EXISTS "Schedules: Delete Own" ON public.schedules;

-- ---------------------------------------------------------------------------
-- 3) Otimizar RLS ((select auth.uid())) e consolidar policies por papel/ação
-- ---------------------------------------------------------------------------
-- profiles
DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
CREATE POLICY "Users read own profile" ON public.profiles
FOR SELECT TO authenticated
USING (id = (select auth.uid()) OR public.is_admin());

-- schedules
DROP POLICY IF EXISTS "Users can create their own schedules" ON public.schedules;
CREATE POLICY "Users can create their own schedules" ON public.schedules
FOR INSERT TO authenticated
WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own schedules" ON public.schedules;
CREATE POLICY "Users can delete their own schedules" ON public.schedules
FOR DELETE TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can update their own schedules" ON public.schedules;
CREATE POLICY "Users can update their own schedules" ON public.schedules
FOR UPDATE TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin())
WITH CHECK ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can view their own schedules" ON public.schedules;
CREATE POLICY "Users can view their own schedules" ON public.schedules
FOR SELECT TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

-- licenses (separar SELECT de INSERT/UPDATE/DELETE para evitar 2 policies permissivas de SELECT)
DROP POLICY IF EXISTS "Admins can manage all licenses" ON public.licenses;
DROP POLICY IF EXISTS "Users can view their own licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can insert licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can update licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can delete licenses" ON public.licenses;

CREATE POLICY "Users can view their own licenses" ON public.licenses
FOR SELECT TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

CREATE POLICY "Admins can insert licenses" ON public.licenses
FOR INSERT TO authenticated
WITH CHECK (public.is_admin());

CREATE POLICY "Admins can update licenses" ON public.licenses
FOR UPDATE TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

CREATE POLICY "Admins can delete licenses" ON public.licenses
FOR DELETE TO authenticated
USING (public.is_admin());

-- notifications
DROP POLICY IF EXISTS "Users can view their own notifications" ON public.notifications;
CREATE POLICY "Users can view their own notifications" ON public.notifications
FOR SELECT TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can update their own notifications" ON public.notifications;
CREATE POLICY "Users can update their own notifications" ON public.notifications
FOR UPDATE TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin())
WITH CHECK ((select auth.uid()) = user_id OR public.is_admin());

-- tickets
DROP POLICY IF EXISTS "Users can view their own tickets" ON public.tickets;
CREATE POLICY "Users can view their own tickets" ON public.tickets
FOR SELECT TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can insert their own tickets" ON public.tickets;
CREATE POLICY "Users can insert their own tickets" ON public.tickets
FOR INSERT TO authenticated
WITH CHECK ((select auth.uid()) = user_id);

-- audit_logs (consolidar SELECT de usuário e admin em uma única policy)
DROP POLICY IF EXISTS "Admins can view audit_logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Users can view their own audit_logs" ON public.audit_logs;
CREATE POLICY "Users can view their own audit_logs" ON public.audit_logs
FOR SELECT TO authenticated
USING ((select auth.uid()) = user_id OR public.is_admin());

-- ---------------------------------------------------------------------------
-- 4) Revogar EXECUTE em funções de trigger/event_trigger da API pública
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'isolate_schedule_solution()',
        'log_audit_event()',
        'protect_notification_content()',
        'protect_schedule_license_status()',
        'protect_schedule_quota()',
        'protect_schedule_version()',
        'protect_ticket_attachment_path()',
        'protect_ticket_insert()',
        'admin_users_require_user_id()',
        'handle_new_user()',
        'protect_admin_accounts()',
        'rls_auto_enable()'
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
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM authenticated', fn);
        EXCEPTION WHEN undefined_object OR undefined_function THEN
            NULL;
        END;
    END LOOP;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0009_live_db_cleanup_and_rls_tuning')
ON CONFLICT (version) DO NOTHING;
