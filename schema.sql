-- ==============================================================================
-- HORIUM - FOTOGRAFIA DO BANCO (SUPABASE POSTGRESQL)
-- Em produção, aplique só o arquivo novo em db/migrations/.
-- Não rode este arquivo inteiro de novo: ele recria o schema e pode esbarrar
-- em trigger antigo que já não está aqui.
-- ==============================================================================
-- HORIUM - SCHEMA COMPLETO DO BANCO DE DADOS (SUPABASE POSTGRESQL)
-- Versão com Hardening de Segurança, Prevenção de BOLA, Paywall Server-Side e Idempotência
-- ==============================================================================

-- 1. TABELA DE ADMINISTRADORES (ADMIN_USERS) COM RLS
CREATE TABLE IF NOT EXISTS public.admin_users (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

-- 1.1 TABELA DE COMPATIBILIDADE DE PERFIS (PROFILES)
-- Garante compatibilidade caso triggers ou políticas antigas busquem public.profiles
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    role TEXT DEFAULT 'user',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public profiles read" ON public.profiles;
DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;

-- 2. FUNÇÃO AUXILIAR DE SEGURANÇA (ADMIN) DINÂMICA E PROTEGIDA
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1 FROM public.admin_users au
        WHERE au.user_id IS NOT NULL AND au.user_id = auth.uid()
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- Dia civil em Brasília. CURRENT_DATE no servidor é UTC e vira o dia seguinte às 21h.
CREATE OR REPLACE FUNCTION public.business_today()
RETURNS DATE AS $$
    SELECT (timezone('America/Sao_Paulo', now()))::date;
$$ LANGUAGE sql STABLE SET search_path = public, pg_temp;

CREATE POLICY "Users read own profile" ON public.profiles
FOR SELECT TO authenticated
USING (id = (select auth.uid()) OR public.is_admin());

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

-- Gerenciamento de Administradores:
-- O papel de administrador depende só de admin_users.user_id = auth.uid().
-- O e-mail da linha não concede acesso.
-- INSERT INTO public.admin_users (user_id, email)
-- VALUES ('<uuid de auth.users>', 'admin@dominio.com');

-- Políticas de RLS para admin_users (Apenas admins gerenciam/visualizam)
DROP POLICY IF EXISTS "Admins can manage admin_users" ON public.admin_users;
CREATE POLICY "Admins can manage admin_users" ON public.admin_users
FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_users_require_user_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.user_id IS NULL THEN
        RAISE EXCEPTION 'admin_users.user_id é obrigatório.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_users_require_user_id ON public.admin_users;
CREATE TRIGGER trg_admin_users_require_user_id
BEFORE INSERT OR UPDATE ON public.admin_users
FOR EACH ROW
EXECUTE FUNCTION public.admin_users_require_user_id();

-- RPC para o frontend consultar status de admin do usuário autenticado de forma segura
CREATE OR REPLACE FUNCTION public.is_current_user_admin()
RETURNS BOOLEAN AS $$
BEGIN
    RETURN public.is_admin();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;


-- 2. TABELA SCHEDULES (Horários Escolares)
CREATE TABLE IF NOT EXISTS public.schedules (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT,
    data JSONB,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()),
    deleted_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    is_licensed BOOLEAN DEFAULT false
);

ALTER TABLE public.schedules DROP CONSTRAINT IF EXISTS chk_schedules_data_size;
ALTER TABLE public.schedules ADD CONSTRAINT chk_schedules_data_size
    CHECK (data IS NULL OR pg_column_size(data) <= 2097152) NOT VALID;

-- Habilitar RLS para schedules
ALTER TABLE public.schedules ENABLE ROW LEVEL SECURITY;

-- Políticas de RLS para schedules
DROP POLICY IF EXISTS "Users can create their own schedules" ON public.schedules;
CREATE POLICY "Users can create their own schedules" ON public.schedules
FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own schedules" ON public.schedules;
CREATE POLICY "Users can delete their own schedules" ON public.schedules
FOR DELETE TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can update their own schedules" ON public.schedules;
CREATE POLICY "Users can update their own schedules" ON public.schedules
FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin()) WITH CHECK ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can view their own schedules" ON public.schedules;
CREATE POLICY "Users can view their own schedules" ON public.schedules
FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin());

-- Trigger para impedir que usuários comuns alterem ou insiram 'is_licensed' diretamente
CREATE OR REPLACE FUNCTION public.protect_schedule_license_status()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT public.is_admin() THEN
        IF TG_OP = 'INSERT' THEN
            NEW.is_licensed := false; -- Força false na criação para não-admins
        ELSIF TG_OP = 'UPDATE' AND NEW.is_licensed IS DISTINCT FROM OLD.is_licensed THEN
            NEW.is_licensed := OLD.is_licensed; -- Força manter o valor anterior
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_schedule_license ON public.schedules;
CREATE TRIGGER trg_protect_schedule_license
BEFORE INSERT OR UPDATE ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.protect_schedule_license_status();

CREATE OR REPLACE FUNCTION public.protect_schedule_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.version IS NULL THEN
        NEW.version := COALESCE(OLD.version, 0) + 1;
    ELSIF OLD.version IS NOT NULL AND NEW.version < OLD.version THEN
        RAISE EXCEPTION 'Versão da grade inválida.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_schedule_version ON public.schedules;
CREATE TRIGGER trg_protect_schedule_version
BEFORE UPDATE ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.protect_schedule_version();

CREATE OR REPLACE FUNCTION public.protect_schedule_quota()
RETURNS TRIGGER AS $$
DECLARE
    v_active_count INTEGER;
BEGIN
    IF NOT public.is_admin() AND NEW.user_id IS NOT NULL AND NEW.deleted_at IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('schedule_quota:' || NEW.user_id::text));

        SELECT COUNT(*) INTO v_active_count
        FROM public.schedules
        WHERE user_id = NEW.user_id
          AND deleted_at IS NULL;

        IF v_active_count >= 50 THEN
            RAISE EXCEPTION 'Limite máximo de 50 grades ativas atingido. Exclua grades antigas para criar novas.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_schedule_quota ON public.schedules;
CREATE TRIGGER trg_protect_schedule_quota
BEFORE INSERT ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.protect_schedule_quota();


-- 2.1 TABELA SCHEDULE_SOLUTIONS (Soluções de Horários Segregadas com Paywall Server-Side)
CREATE TABLE IF NOT EXISTS public.schedule_solutions (
    schedule_id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    fixed_lessons JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()),
    CONSTRAINT fk_schedule_solutions_schedule
        FOREIGN KEY (schedule_id)
        REFERENCES public.schedules(id)
        ON DELETE CASCADE
        DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE public.schedule_solutions DROP CONSTRAINT IF EXISTS chk_schedule_solutions_size;
ALTER TABLE public.schedule_solutions ADD CONSTRAINT chk_schedule_solutions_size
    CHECK (pg_column_size(fixed_lessons) <= 1048576) NOT VALID;

-- Habilitar RLS para schedule_solutions (Leitura pública bloqueada, acesso apenas via RPC get_schedule_solution)
ALTER TABLE public.schedule_solutions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can manage schedule_solutions" ON public.schedule_solutions;
CREATE POLICY "Admins can manage schedule_solutions" ON public.schedule_solutions
FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Trigger para isolar fixedLessons e impedir vazamento no SELECT da tabela schedules
CREATE OR REPLACE FUNCTION public.isolate_schedule_solution()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.id IS NULL THEN
        NEW.id := gen_random_uuid();
    END IF;

    -- Se o payload contiver fixedLessons com array de itens alocados, salva na tabela protegida schedule_solutions
    IF NEW.data ? 'fixedLessons' 
       AND jsonb_typeof(NEW.data -> 'fixedLessons') = 'array' 
       AND jsonb_array_length(NEW.data -> 'fixedLessons') > 0 THEN
        INSERT INTO public.schedule_solutions (schedule_id, user_id, fixed_lessons, updated_at)
        VALUES (NEW.id, NEW.user_id, NEW.data -> 'fixedLessons', timezone('utc', now()))
        ON CONFLICT (schedule_id) DO UPDATE 
        SET fixed_lessons = EXCLUDED.fixed_lessons,
            user_id = EXCLUDED.user_id,
            updated_at = timezone('utc', now())
        WHERE public.schedule_solutions.user_id IS NOT DISTINCT FROM EXCLUDED.user_id
           OR public.is_admin();
    END IF;

    -- A solução nunca fica em schedules.data. O SELECT do dono não é o canal do paywall;
    -- a entrega ocorre só em get_schedule_solution. Vale para admin e não admin, e não
    -- depende de is_licensed (esse flag ainda pode estar true quando este trigger roda).
    IF NEW.data IS NOT NULL AND jsonb_typeof(NEW.data) = 'object' AND (NEW.data ? 'fixedLessons') THEN
        NEW.data := NEW.data - 'fixedLessons';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_isolate_schedule_solution ON public.schedules;
CREATE TRIGGER trg_isolate_schedule_solution
BEFORE INSERT OR UPDATE ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.isolate_schedule_solution();


-- 3. TABELA LICENSES (Licenças de Turmas e Planos)
CREATE TABLE IF NOT EXISTS public.licenses (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    schedule_id UUID REFERENCES public.schedules(id) ON DELETE SET NULL,
    is_legacy_unscoped BOOLEAN NOT NULL DEFAULT false,
    payment_date DATE,
    classes_amount INTEGER,
    value_paid NUMERIC,
    payment_method TEXT,
    payment_status TEXT CHECK (payment_status IN ('Aguardando', 'Aprovado', 'Rejeitado', 'under_review')),
    valid_until DATE,
    receipt_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

ALTER TABLE public.licenses
    ADD COLUMN IF NOT EXISTS is_legacy_unscoped BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_licenses_receipt_url_unique
    ON public.licenses(receipt_url)
    WHERE receipt_url IS NOT NULL;

ALTER TABLE public.licenses DROP CONSTRAINT IF EXISTS chk_licenses_positive_values;
ALTER TABLE public.licenses ADD CONSTRAINT chk_licenses_positive_values CHECK (
    (value_paid IS NULL OR value_paid > 0) AND 
    (classes_amount IS NULL OR classes_amount > 0)
);

ALTER TABLE public.licenses DROP CONSTRAINT IF EXISTS chk_licenses_receipt_url_safe;
-- URLs absolutas antigas deixam de ser aceitas. Só permanece caminho relativo do bucket.
UPDATE public.licenses
SET receipt_url = NULL
WHERE receipt_url IS NOT NULL
  AND receipt_url !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$';
ALTER TABLE public.licenses ADD CONSTRAINT chk_licenses_receipt_url_safe CHECK (
    receipt_url IS NULL OR
    receipt_url ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
);

-- Habilitar RLS para licenses
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;

-- Políticas de RLS para licenses
DROP POLICY IF EXISTS "Service role can manage all licenses" ON public.licenses;
CREATE POLICY "Service role can manage all licenses" ON public.licenses
FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can manage all licenses" ON public.licenses;
DROP POLICY IF EXISTS "Users can view their own licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can insert licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can update licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can delete licenses" ON public.licenses;

CREATE POLICY "Users can view their own licenses" ON public.licenses
FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin());

CREATE POLICY "Admins can insert licenses" ON public.licenses
FOR INSERT TO authenticated WITH CHECK (public.is_admin());

CREATE POLICY "Admins can update licenses" ON public.licenses
FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Admins can delete licenses" ON public.licenses
FOR DELETE TO authenticated USING (public.is_admin());

-- Remoção de INSERT direto para usuários comuns: novos pedidos devem ser criados exclusivamente
-- via RPC segura request_license_order para garantir cálculo oficial de preços e auditoria no servidor.
DROP POLICY IF EXISTS "Users can insert their own licenses" ON public.licenses;


-- 4. TABELA NOTIFICATIONS (Notificações do Usuário)
CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

-- Habilitar RLS para notifications
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own notifications" ON public.notifications;
CREATE POLICY "Users can view their own notifications" ON public.notifications
FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can update their own notifications" ON public.notifications;
CREATE POLICY "Users can update their own notifications" ON public.notifications
FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin()) WITH CHECK ((select auth.uid()) = user_id OR public.is_admin());

-- Trigger para impedir que usuários comuns alterem o conteúdo das notificações administrativas (apenas is_read pode ser modificado)
CREATE OR REPLACE FUNCTION public.protect_notification_content()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT public.is_admin() THEN
        IF NEW.title IS DISTINCT FROM OLD.title OR 
           NEW.message IS DISTINCT FROM OLD.message OR 
           NEW.user_id IS DISTINCT FROM OLD.user_id THEN
            RAISE EXCEPTION 'Apenas o status de leitura da notificação pode ser atualizado.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_notification_content ON public.notifications;
CREATE TRIGGER trg_protect_notification_content
BEFORE UPDATE ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.protect_notification_content();

-- INSERT restrito: apenas admins e service_role podem criar notificações.
-- Notificações para usuários comuns são criadas via RPCs SECURITY DEFINER (ex: approve_license_rpc).
DROP POLICY IF EXISTS "Users can insert notifications" ON public.notifications;
DROP POLICY IF EXISTS "Admins can insert notifications" ON public.notifications;
CREATE POLICY "Admins can insert notifications" ON public.notifications
FOR INSERT TO authenticated WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Service role can insert notifications" ON public.notifications;
CREATE POLICY "Service role can insert notifications" ON public.notifications
FOR INSERT TO service_role WITH CHECK (true);


-- 5. TABELA TICKETS (Chamados de Suporte)
CREATE TABLE IF NOT EXISTS public.tickets (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    description TEXT NOT NULL,
    image_url TEXT,
    status TEXT DEFAULT 'aberto' CHECK (status IN ('aberto', 'em_andamento', 'fechado')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

-- Habilitar RLS para tickets
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own tickets" ON public.tickets;
CREATE POLICY "Users can view their own tickets" ON public.tickets
FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users can insert their own tickets" ON public.tickets;
CREATE POLICY "Users can insert their own tickets" ON public.tickets
FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Admins can update tickets" ON public.tickets;
CREATE POLICY "Admins can update tickets" ON public.tickets
FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Validação na criação de chamado: status inicial fixo, cota e limites de tamanho
CREATE OR REPLACE FUNCTION public.protect_ticket_insert()
RETURNS TRIGGER AS $$
DECLARE
    v_open_count INTEGER;
BEGIN
    IF NOT public.is_admin() THEN
        NEW.status := 'aberto';
    END IF;

    IF char_length(btrim(COALESCE(NEW.subject, ''))) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Assunto do chamado inválido (1 a 200 caracteres).';
    END IF;

    IF char_length(btrim(COALESCE(NEW.description, ''))) NOT BETWEEN 1 AND 5000 THEN
        RAISE EXCEPTION 'Descrição do chamado inválida (1 a 5000 caracteres).';
    END IF;

    IF NOT public.is_admin() AND NEW.user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('ticket_quota:' || NEW.user_id::text));

        SELECT COUNT(*) INTO v_open_count
        FROM public.tickets
        WHERE user_id = NEW.user_id
          AND status IN ('aberto', 'em_andamento');

        IF v_open_count >= 5 THEN
            RAISE EXCEPTION 'Você já possui 5 chamados abertos. Aguarde o atendimento antes de abrir outro.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_ticket_insert ON public.tickets;
CREATE TRIGGER trg_protect_ticket_insert
BEFORE INSERT ON public.tickets
FOR EACH ROW
EXECUTE FUNCTION public.protect_ticket_insert();

-- Anexo só pode ser caminho relativo na pasta do autor. URL absoluta é recusada.
CREATE OR REPLACE FUNCTION public.protect_ticket_attachment_path()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.image_url IS NULL OR btrim(NEW.image_url) = '' THEN
        NEW.image_url := NULL;
        RETURN NEW;
    END IF;

    IF NEW.image_url !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
       OR split_part(NEW.image_url, '/', 1) IS DISTINCT FROM NEW.user_id::text THEN
        RAISE EXCEPTION 'Caminho de anexo inválido ou inseguro.';
    END IF;

    IF NOT public.is_admin() AND NEW.user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Caminho de anexo inválido ou inseguro.';
    END IF;

    IF TG_OP = 'INSERT' OR NEW.image_url IS DISTINCT FROM OLD.image_url THEN
        IF NOT EXISTS (
            SELECT 1
            FROM storage.objects o
            WHERE o.bucket_id = 'tickets-attachments'
              AND o.name = NEW.image_url
        ) THEN
            RAISE EXCEPTION 'Anexo não encontrado no armazenamento do usuário.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_ticket_attachment ON public.tickets;
CREATE TRIGGER trg_protect_ticket_attachment
BEFORE INSERT OR UPDATE ON public.tickets
FOR EACH ROW
EXECUTE FUNCTION public.protect_ticket_attachment_path();

-- Remove o trigger legado do projeto, que lia public.profiles.is_admin
-- (coluna inexistente) e quebrava qualquer UPDATE em tickets.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS signature
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'protect_ticket_status'
    LOOP
        EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', r.signature);
    END LOOP;
END $$;

UPDATE public.tickets
SET image_url = NULL
WHERE image_url IS NOT NULL
  AND (
    image_url !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
    OR split_part(image_url, '/', 1) IS DISTINCT FROM user_id::text
  );


-- 6. TABELA AUDIT_LOGS (Logs de Auditoria de Operações)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    table_name TEXT,
    record_id UUID,
    action TEXT,
    old_data JSONB,
    new_data JSONB,
    user_id UUID,
    client_ip TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

-- Garante retrocompatibilidade se a tabela já existir sem a coluna client_ip
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS client_ip TEXT;


-- Habilitar RLS para audit_logs
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Políticas de RLS restritivas para audit_logs (Isolamento Multi-Tenant e imutabilidade para authenticated)
DROP POLICY IF EXISTS "Permitir acesso audit_logs" ON public.audit_logs;

DROP POLICY IF EXISTS "Service role can manage audit_logs" ON public.audit_logs;
CREATE POLICY "Service role can manage audit_logs" ON public.audit_logs
FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can view audit_logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Users can view their own audit_logs" ON public.audit_logs;
CREATE POLICY "Users can view their own audit_logs" ON public.audit_logs
FOR SELECT TO authenticated 
USING ((select auth.uid()) = user_id OR public.is_admin());

-- Triggers automáticos para auditoria de operações em licenças e horários
CREATE OR REPLACE FUNCTION public.log_audit_event()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, user_id, created_at)
    VALUES (
        TG_TABLE_NAME,
        COALESCE(NEW.id, OLD.id),
        TG_OP,
        -- O JSON da grade fica em schedules.data. A auditoria guarda o evento, não uma cópia inteira a cada auto-save.
        CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - 'data' ELSE NULL END,
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - 'data' ELSE NULL END,
        auth.uid(),
        timezone('utc', now())
    );
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_audit_licenses ON public.licenses;
CREATE TRIGGER trg_audit_licenses
AFTER INSERT OR UPDATE OR DELETE ON public.licenses
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

DROP TRIGGER IF EXISTS trg_audit_schedules ON public.schedules;
DROP TRIGGER IF EXISTS trg_audit_schedules_ins_del ON public.schedules;
DROP TRIGGER IF EXISTS trg_audit_schedules_upd ON public.schedules;
CREATE TRIGGER trg_audit_schedules_ins_del
AFTER INSERT OR DELETE ON public.schedules
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

CREATE TRIGGER trg_audit_schedules_upd
AFTER UPDATE ON public.schedules
FOR EACH ROW
WHEN (OLD.is_licensed IS DISTINCT FROM NEW.is_licensed OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
EXECUTE FUNCTION public.log_audit_event();

DROP TRIGGER IF EXISTS trg_audit_admin_users ON public.admin_users;
CREATE TRIGGER trg_audit_admin_users
AFTER INSERT OR UPDATE OR DELETE ON public.admin_users
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

DROP TRIGGER IF EXISTS trg_audit_tickets ON public.tickets;
CREATE TRIGGER trg_audit_tickets
AFTER INSERT OR UPDATE OR DELETE ON public.tickets
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();


-- 7. FUNÇÕES SEGURAS PARA ADMINISTRAÇÃO E REGRAS DE NEGÓCIO (RPC COM SECURITY DEFINER)

-- RPC para buscar licenças paginadas com e-mail dos usuários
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

-- RPC para aprovação idempotente de licença
DROP FUNCTION IF EXISTS public.approve_license_rpc(UUID, DATE);
CREATE OR REPLACE FUNCTION public.approve_license_rpc(
    p_license_id UUID,
    p_valid_until DATE
)
RETURNS VOID AS $$
DECLARE
    v_schedule_id UUID;
    v_user_id UUID;
    v_classes_amount INTEGER;
    v_payment_status TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem aprovar licenças.';
    END IF;

    IF p_valid_until IS NULL OR p_valid_until < public.business_today() THEN
        RAISE EXCEPTION 'Data de validade inválida ou no passado.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licença não encontrada.';
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    -- Trava e verificação de idempotência
    SELECT payment_status INTO v_payment_status
    FROM public.licenses
    WHERE id = p_license_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licença não encontrada.';
    END IF;

    IF v_payment_status = 'Aprovado' THEN
        -- Já aprovado: operação idempotente
        RETURN;
    END IF;

    IF v_payment_status = 'Rejeitado' THEN
        RAISE EXCEPTION 'Licença já foi rejeitada.';
    END IF;

    -- Atualiza o status e a data de validade da licença
    UPDATE public.licenses
    SET 
        payment_status = 'Aprovado',
        valid_until = p_valid_until
    WHERE id = p_license_id
    RETURNING schedule_id, user_id, classes_amount INTO v_schedule_id, v_user_id, v_classes_amount;

    -- Sincroniza a tabela schedules (mesmo se schedule_id era NULL originalmente na solicitação)
    IF v_schedule_id IS NULL AND v_user_id IS NOT NULL THEN
        SELECT id INTO v_schedule_id
        FROM public.schedules s
        WHERE s.user_id = v_user_id
          AND s.deleted_at IS NULL
          AND COALESCE(v_classes_amount, 0) >= (
                CASE
                    WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                    ELSE 0
                END
          )
        ORDER BY s.created_at DESC
        LIMIT 1;

        IF v_schedule_id IS NOT NULL THEN
            UPDATE public.licenses
            SET schedule_id = v_schedule_id,
                is_legacy_unscoped = false
            WHERE id = p_license_id;
        END IF;
    END IF;

    IF v_schedule_id IS NOT NULL THEN
        UPDATE public.schedules
        SET 
            is_licensed = true,
            updated_at = timezone('utc', now())
        WHERE id = v_schedule_id;
    END IF;

    -- Cria notificação única para o usuário
    IF v_user_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, message)
        VALUES (
            v_user_id,
            'Licença Aprovada! 🎊',
            'Seu pagamento foi confirmado. Sua licença ficará ativa até ' || to_char(p_valid_until, 'DD/MM/YYYY') || '.'
        );
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC para rejeitar licença e revogar a solução já gravada (Admin)
DROP FUNCTION IF EXISTS public.reject_license_rpc(UUID);
CREATE OR REPLACE FUNCTION public.reject_license_rpc(
    p_license_id UUID
)
RETURNS VOID AS $$
DECLARE
    v_user_id UUID;
    v_payment_status TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem rejeitar licenças.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    SELECT payment_status, user_id INTO v_payment_status, v_user_id
    FROM public.licenses
    WHERE id = p_license_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_payment_status = 'Rejeitado' THEN
        RETURN;
    END IF;

    IF v_payment_status NOT IN ('Aguardando', 'under_review') THEN
        RAISE EXCEPTION 'Apenas licenças pendentes podem ser rejeitadas.';
    END IF;

    UPDATE public.licenses
    SET payment_status = 'Rejeitado',
        valid_until = NULL
    WHERE id = p_license_id;

    IF v_user_id IS NULL THEN
        RETURN;
    END IF;

    -- Grades que não tenham outra licença aprovada e vigente perdem a solução.
    UPDATE public.schedules s
    SET is_licensed = false,
        data = CASE
            WHEN s.data ? 'fixedLessons' THEN s.data - 'fixedLessons'
            ELSE s.data
        END,
        updated_at = timezone('utc', now())
    WHERE s.user_id = v_user_id
      AND NOT EXISTS (
            SELECT 1
            FROM public.licenses l
            WHERE l.user_id = v_user_id
              AND l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND COALESCE(l.classes_amount, 0) >= (
                    CASE
                        WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                        ELSE 0
                    END
              )
              AND (l.schedule_id = s.id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
      );

    INSERT INTO public.notifications (user_id, title, message)
    VALUES (
        v_user_id,
        'Licença não aprovada',
        'Não confirmamos este pagamento. Você pode enviar outro comprovante ou falar com o suporte.'
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC para excluir licença permanentemente (Admin)
DROP FUNCTION IF EXISTS public.delete_license_rpc(UUID);
CREATE OR REPLACE FUNCTION public.delete_license_rpc(
    p_license_id UUID
)
RETURNS VOID AS $$
DECLARE
    v_user_id UUID;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem excluir licenças.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    DELETE FROM public.licenses
    WHERE id = p_license_id
    RETURNING user_id INTO v_user_id;

    IF v_user_id IS NULL THEN
        RETURN;
    END IF;

    UPDATE public.schedules s
    SET is_licensed = false,
        data = CASE
            WHEN s.data ? 'fixedLessons' THEN s.data - 'fixedLessons'
            ELSE s.data
        END,
        updated_at = timezone('utc', now())
    WHERE s.user_id = v_user_id
      AND NOT EXISTS (
            SELECT 1
            FROM public.licenses l
            WHERE l.user_id = v_user_id
              AND l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND COALESCE(l.classes_amount, 0) >= (
                    CASE
                        WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                        ELSE 0
                    END
              )
              AND (l.schedule_id = s.id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
      );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC para contagem de licenças pendentes (Admin)
DROP FUNCTION IF EXISTS public.get_pending_licenses_count_rpc();
CREATE OR REPLACE FUNCTION public.get_pending_licenses_count_rpc()
RETURNS INTEGER AS $$
DECLARE
    v_count INTEGER := 0;
BEGIN
    IF NOT public.is_admin() THEN
        RETURN 0;
    END IF;

    SELECT COALESCE(COUNT(*), 0) INTO v_count
    FROM public.licenses
    WHERE payment_status IN ('Aguardando', 'under_review');

    RETURN COALESCE(v_count, 0);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC para listagem administrativa paginada de chamados com e-mail do autor (Admin)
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

-- RPC para atualização de status de chamado pelo administrador
DROP FUNCTION IF EXISTS public.update_ticket_status_rpc(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.update_ticket_status_rpc(
    p_ticket_id UUID,
    p_status TEXT
)
RETURNS VOID AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem atualizar chamados.';
    END IF;

    IF p_status NOT IN ('aberto', 'em_andamento', 'fechado') THEN
        RAISE EXCEPTION 'Status inválido. Deve ser aberto, em_andamento ou fechado.';
    END IF;

    UPDATE public.tickets
    SET status = p_status
    WHERE id = p_ticket_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC para solicitar compra de licença com cálculo seguro de preço no servidor (Prevenção de BOLA / Tampering)
DROP FUNCTION IF EXISTS public.request_license_order(UUID, TEXT, INTEGER, TEXT);
CREATE OR REPLACE FUNCTION public.request_license_order(
    p_schedule_id UUID,
    p_duration TEXT,
    p_classes_amount INTEGER,
    p_receipt_path TEXT
)
RETURNS UUID AS $$
DECLARE
    v_schedule_owner UUID;
    v_actual_classes_count INTEGER;
    v_price_per_class NUMERIC;
    v_total_price NUMERIC;
    v_license_id UUID;
    v_pending_count INTEGER;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuário não autenticado.';
    END IF;

    IF p_schedule_id IS NULL THEN
        RAISE EXCEPTION 'A grade (schedule_id) é obrigatória para solicitar licença.';
    END IF;

    IF p_duration IS NULL OR btrim(p_duration) = '' THEN
        RAISE EXCEPTION 'Duração de plano inválida.';
    END IF;

    IF p_classes_amount IS NULL OR p_classes_amount <= 0 OR p_classes_amount > 100 THEN
        RAISE EXCEPTION 'Quantidade de turmas inválida: %', p_classes_amount;
    END IF;

    IF p_receipt_path IS NULL OR btrim(p_receipt_path) = '' THEN
        RAISE EXCEPTION 'O comprovante de pagamento é obrigatório.';
    END IF;

    -- Só caminho relativo na pasta do usuário autenticado. URL absoluta é recusada.
    IF p_receipt_path !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
       OR split_part(p_receipt_path, '/', 1) IS DISTINCT FROM auth.uid()::text THEN
        RAISE EXCEPTION 'Caminho de comprovante inválido ou inseguro.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('license_order:' || auth.uid()::text));

    SELECT COUNT(*) INTO v_pending_count
    FROM public.licenses
    WHERE user_id = auth.uid()
      AND payment_status IN ('Aguardando', 'under_review');

    IF v_pending_count >= 3 THEN
        RAISE EXCEPTION 'Há pedidos pendentes demais. Aguarde a análise ou cancele um pedido antigo.';
    END IF;

    SELECT user_id,
           CASE
               WHEN jsonb_typeof(data->'classes') = 'array' THEN jsonb_array_length(data->'classes')
               ELSE 0
           END
    INTO v_schedule_owner, v_actual_classes_count
    FROM public.schedules
    WHERE id = p_schedule_id AND deleted_at IS NULL;

    IF v_schedule_owner IS NULL OR v_schedule_owner IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'A grade especificada não pertence ao usuário autenticado.';
    END IF;

    IF v_actual_classes_count > 0 AND p_classes_amount < v_actual_classes_count THEN
        RAISE EXCEPTION 'A quantidade contratada (% turmas) não pode ser inferior ao total de turmas cadastradas na grade (% turmas).',
            p_classes_amount, v_actual_classes_count;
    END IF;

    -- Validação da duração e determinação do preço unitário oficial
    IF p_duration = '06 meses' THEN
        v_price_per_class := 15.00;
    ELSIF p_duration = '1 ano' THEN
        v_price_per_class := 25.00;
    ELSIF p_duration = '2 anos' THEN
        v_price_per_class := 50.00;
    ELSE
        RAISE EXCEPTION 'Duração de plano inválida: %', p_duration;
    END IF;

    v_total_price := p_classes_amount * v_price_per_class;

    IF NOT EXISTS (
        SELECT 1
        FROM storage.objects o
        WHERE o.bucket_id = 'receipts'
          AND o.name = p_receipt_path
    ) THEN
        RAISE EXCEPTION 'Comprovante não encontrado no armazenamento do usuário.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.licenses
        WHERE receipt_url = p_receipt_path
    ) THEN
        RAISE EXCEPTION 'Este comprovante já foi utilizado em outro pedido de licença.';
    END IF;

    -- Insere a licença com valor e dados auditados no servidor
    INSERT INTO public.licenses (
        user_id,
        schedule_id,
        is_legacy_unscoped,
        payment_date,
        classes_amount,
        value_paid,
        payment_method,
        payment_status,
        receipt_url
    ) VALUES (
        auth.uid(),
        p_schedule_id,
        false,
        public.business_today(),
        p_classes_amount,
        v_total_price,
        'PIX',
        'Aguardando',
        p_receipt_path
    ) RETURNING id INTO v_license_id;

    INSERT INTO public.notifications (user_id, title, message)
    VALUES (
        auth.uid(),
        'Pedido de licença recebido',
        'Recebemos seu comprovante. A análise leva até 2 dias úteis. Avisaremos quando a licença for aprovada ou recusada.'
    );

    RETURN v_license_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- RPC de Paywall Seguro: Entrega a solução da grade apenas se houver licença ativa
DROP FUNCTION IF EXISTS public.get_schedule_solution(UUID);
CREATE OR REPLACE FUNCTION public.get_schedule_solution(
    p_schedule_id UUID
)
RETURNS JSONB AS $$
DECLARE
    v_owner_id UUID;
    v_is_licensed BOOLEAN;
    v_data JSONB;
    v_solution JSONB;
    v_class_count INTEGER;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Acesso negado.';
    END IF;

    SELECT user_id, is_licensed, data,
           CASE
               WHEN jsonb_typeof(data->'classes') = 'array' THEN jsonb_array_length(data->'classes')
               ELSE 0
           END
    INTO v_owner_id, v_is_licensed, v_data, v_class_count
    FROM public.schedules
    WHERE id = p_schedule_id AND deleted_at IS NULL;

    IF v_owner_id IS NULL THEN
        RAISE EXCEPTION 'Horário não encontrado.';
    END IF;

    -- IS DISTINCT FROM evita bypass quando auth.uid() é NULL (comparação <> NULL = NULL).
    IF v_owner_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado.';
    END IF;

    -- Validação do Paywall no Servidor (Valida estritamente vigência e cupo na tabela licenses)
    IF NOT public.is_admin() THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.licenses l
            WHERE l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND l.user_id = v_owner_id
              AND COALESCE(l.classes_amount, 0) >= COALESCE(v_class_count, 0)
              AND (l.schedule_id = p_schedule_id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
        ) THEN
            -- Revogação efetiva: a flag e qualquer cópia legada da solução saem no mesmo UPDATE.
            UPDATE public.schedules
            SET is_licensed = false,
                data = CASE
                    WHEN data ? 'fixedLessons' THEN data - 'fixedLessons'
                    ELSE data
                END,
                updated_at = timezone('utc', now())
            WHERE id = p_schedule_id
              AND (
                    is_licensed IS DISTINCT FROM false
                    OR (data ? 'fixedLessons')
              );
            -- Retorna vazio em vez de lançar erro: um RAISE EXCEPTION desfaz o UPDATE acima.
            RETURN '[]'::jsonb;
        END IF;
    END IF;

    -- Auto-sincronização caso a licença esteja ativa mas o campo is_licensed ainda estivesse false
    IF NOT v_is_licensed THEN
        UPDATE public.schedules
        SET is_licensed = true, updated_at = timezone('utc', now())
        WHERE id = p_schedule_id;
    END IF;

    -- Busca a solução prioritariamente na tabela protegida schedule_solutions
    SELECT fixed_lessons INTO v_solution
    FROM public.schedule_solutions
    WHERE schedule_id = p_schedule_id;

    -- Fallback para retrocompatibilidade caso ainda esteja no campo data de schedules
    IF v_solution IS NULL 
       OR jsonb_typeof(v_solution) <> 'array' 
       OR jsonb_array_length(v_solution) = 0 THEN
        IF v_data ? 'fixedLessons' AND jsonb_typeof(v_data -> 'fixedLessons') = 'array' THEN
            v_solution := v_data -> 'fixedLessons';
        ELSE
            v_solution := '[]'::jsonb;
        END IF;
    END IF;

    RETURN v_solution;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;


-- 7. CONFIGURAÇÃO DE STORAGE BUCKETS (PRIVADOS, RESTRITOS E ISOLADOS)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES 
    ('receipts', 'receipts', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']),
    ('tickets-attachments', 'tickets-attachments', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET 
    public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

-- Políticas de Storage para Comprovantes (receipts)
DROP POLICY IF EXISTS "Authenticated users can upload receipts" ON storage.objects;
CREATE POLICY "Authenticated users can upload receipts" ON storage.objects
FOR INSERT TO authenticated 
WITH CHECK (
    bucket_id = 'receipts' 
    AND (storage.foldername(name))[1] = auth.uid()::text
);

DROP POLICY IF EXISTS "Users can read receipts" ON storage.objects;
CREATE POLICY "Users can read receipts" ON storage.objects
FOR SELECT TO authenticated 
USING (
    bucket_id = 'receipts' 
    AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_admin())
);

DROP POLICY IF EXISTS "Users and admins can delete receipts" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete receipts" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete own receipts" ON storage.objects;
CREATE POLICY "Users can delete own receipts" ON storage.objects
FOR DELETE TO authenticated 
USING (
    bucket_id = 'receipts' 
    AND (
        public.is_admin()
        OR (
            (storage.foldername(name))[1] = auth.uid()::text
            AND NOT EXISTS (
                SELECT 1
                FROM public.licenses l
                WHERE l.receipt_url = name
            )
        )
    )
);

-- Políticas de Storage para Anexos de Tickets (tickets-attachments)
DROP POLICY IF EXISTS "Authenticated users can upload ticket attachments" ON storage.objects;
CREATE POLICY "Authenticated users can upload ticket attachments" ON storage.objects
FOR INSERT TO authenticated 
WITH CHECK (
    bucket_id = 'tickets-attachments' 
    AND (storage.foldername(name))[1] = auth.uid()::text
);

DROP POLICY IF EXISTS "Users can read ticket attachments" ON storage.objects;
CREATE POLICY "Users can read ticket attachments" ON storage.objects
FOR SELECT TO authenticated 
USING (
    bucket_id = 'tickets-attachments' 
    AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_admin())
);

DROP POLICY IF EXISTS "Users can delete own ticket attachments" ON storage.objects;
CREATE POLICY "Users can delete own ticket attachments" ON storage.objects
FOR DELETE TO authenticated
USING (
    bucket_id = 'tickets-attachments'
    AND (
        public.is_admin()
        OR (
            (storage.foldername(name))[1] = auth.uid()::text
            AND NOT EXISTS (
                SELECT 1
                FROM public.tickets t
                WHERE t.image_url = name
            )
        )
    )
);


-- 8. ÍNDICES DE PERFORMANCE E ESCALABILIDADE (POSTGRESQL)
CREATE INDEX IF NOT EXISTS idx_schedules_user_deleted ON public.schedules(user_id, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedules_deleted_at ON public.schedules(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_licenses_user_id ON public.licenses(user_id);
CREATE INDEX IF NOT EXISTS idx_licenses_schedule_id ON public.licenses(schedule_id);
CREATE INDEX IF NOT EXISTS idx_licenses_pending ON public.licenses(payment_status) WHERE payment_status IN ('Aguardando', 'under_review');
CREATE INDEX IF NOT EXISTS idx_licenses_valid_until ON public.licenses(valid_until);
CREATE INDEX IF NOT EXISTS idx_licenses_created_at ON public.licenses(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_licenses_user_status ON public.licenses(user_id, payment_status);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_user_id ON public.tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON public.tickets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON public.audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_created ON public.audit_logs(table_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_users_user_id ON public.admin_users(user_id);
CREATE INDEX IF NOT EXISTS idx_schedule_solutions_user_id ON public.schedule_solutions(user_id);


-- 10. RPC para envio seguro de notificação administrativa
DROP FUNCTION IF EXISTS public.send_admin_notification(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.send_admin_notification(
    p_user_id UUID,
    p_title TEXT,
    p_message TEXT
)
RETURNS VOID AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem enviar notificações.';
    END IF;

    IF p_user_id IS NULL OR p_title IS NULL OR p_message IS NULL THEN
        RAISE EXCEPTION 'Parâmetros user_id, title e message são obrigatórios.';
    END IF;

    INSERT INTO public.notifications (user_id, title, message)
    VALUES (p_user_id, p_title, p_message);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;


-- 9. MIGRAÇÃO DE RETROCOMPATIBILIDADE: Segregar fixedLessons legadas existentes
DO $$
BEGIN
    -- 1. Copiar fixedLessons existentes em schedules para schedule_solutions (se houver dados)
    INSERT INTO public.schedule_solutions (schedule_id, user_id, fixed_lessons, updated_at)
    SELECT 
        s.id, 
        s.user_id, 
        s.data -> 'fixedLessons', 
        timezone('utc', now())
    FROM public.schedules s
    WHERE s.data ? 'fixedLessons'
      AND jsonb_typeof(s.data -> 'fixedLessons') = 'array'
      AND jsonb_array_length(s.data -> 'fixedLessons') > 0
    ON CONFLICT (schedule_id) DO UPDATE
    SET fixed_lessons = EXCLUDED.fixed_lessons,
        updated_at = timezone('utc', now());

    -- 2. A coluna data não guarda a solução, com ou sem licença.
    --    A cópia já foi para schedule_solutions no passo anterior.
    UPDATE public.schedules
    SET data = data - 'fixedLessons'
    WHERE data ? 'fixedLessons';
END;
$$;

-- 11. schema_migrations fica fora da API pública.
-- Sem policy para anon e authenticated. service_role continua pelo bypass de RLS.
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'schema_migrations'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.schema_migrations', r.policyname);
    END LOOP;
END $$;

REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON TABLE public.schema_migrations FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON TABLE public.schema_migrations FROM authenticated';
    END IF;
END $$;

-- 12. Grants: RPCs e funções auxiliares restritas a authenticated (não anon/PUBLIC)
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'is_admin()',
        'business_today()',
        'get_schedule_solution(uuid)',
        'request_license_order(uuid, text, integer, text)',
        'approve_license_rpc(uuid, date)',
        'reject_license_rpc(uuid)',
        'delete_license_rpc(uuid)',
        'get_pending_licenses_count_rpc()',
        'get_admin_tickets(integer, integer)',
        'update_ticket_status_rpc(uuid, text)',
        'send_admin_notification(uuid, text, text)',
        'is_current_user_admin()',
        'get_admin_licenses(integer, integer)'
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
VALUES
    ('0001_profiles_rls_and_license_notices'),
    ('0002_admin_identity_and_audit_immutability'),
    ('0003_close_open_policies_and_migration_ledger'),
    ('0004_audit_payload_license_revocation'),
    ('0005_security_hardening'),
    ('0006_schedules_version_occ'),
    ('0007_paywall_and_hardening'),
    ('0008_commercial_hardening'),
    ('0009_live_db_cleanup_and_rls_tuning'),
    ('0010_admin_pagination'),
    ('0011_fix_handle_new_user_profile_columns')
ON CONFLICT (version) DO NOTHING;

