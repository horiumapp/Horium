import { supabase } from './supabaseClient';

export interface AppNotification {
    id: string;
    user_id: string;
    title: string;
    message: string;
    is_read: boolean;
    created_at: string;
}

export const notificationService = {
    async getNotifications(userId: string): Promise<AppNotification[]> {
        try {
            const { data, error } = await supabase
                .from('notifications')
                .select('*')
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(50);

            if (error) {
                console.warn('Could not fetch notifications:', error.message);
                return [];
            }
            return data || [];
        } catch (e) {
            return [];
        }
    },

    async getUnreadCount(userId: string): Promise<number> {
        const { count, error } = await supabase
            .from('notifications')
            .select('*', { count: 'exact', head: true })
            .eq('user_id', userId)
            .eq('is_read', false);

        if (error) {
            console.error('Error counting notifications:', error);
            return 0;
        }
        return count || 0;
    },

    async markAsRead(notificationId: string): Promise<boolean> {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return false;

        const { error } = await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('id', notificationId)
            .eq('user_id', user.id);

        if (error) {
            console.error('Error marking notification as read:', error);
            return false;
        }
        return true;
    },

    async markAllAsRead(userId: string): Promise<boolean> {
        const { error } = await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('user_id', userId)
            .eq('is_read', false);

        if (error) {
            console.error('Error marking all as read:', error);
            return false;
        }
        return true;
    },

    /**
     * Cria notificação para um usuário via RPC segura (apenas administradores).
     * Notificações para usuários comuns são criadas automaticamente via RPCs SECURITY DEFINER do banco.
     */
    async createNotification(userId: string, title: string, message: string): Promise<boolean> {
        const { error } = await supabase.rpc('send_admin_notification', {
            p_user_id: userId,
            p_title: title,
            p_message: message,
        });

        if (error) {
            console.error('Error creating notification via RPC:', error);
            return false;
        }
        return true;
    }
};
