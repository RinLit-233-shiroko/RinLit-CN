import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';

export const prerender = false;

const reply = (body: Record<string, unknown>, status = 200) => Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff' },
});

const accountDeletionConfigured = () => Boolean(
    import.meta.env.SUPABASE_SERVICE_ROLE_KEY
    && import.meta.env.PUBLIC_SUPABASE_URL
    && import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

export const GET: APIRoute = async () => reply({ available: accountDeletionConfigured() });

export const POST: APIRoute = async ({ request, url }) => {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return reply({ error: '不允许跨站请求。' }, 403);
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return reply({ error: '请先登录，再注销账户。' }, 401);

    const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL;
    const publicKey = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    const serviceKey = import.meta.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !publicKey || !serviceKey) {
        return reply({ error: '注销服务暂不可用，请联系 RinLit。' }, 503);
    }

    try {
        const body = await request.json().catch(() => null);
        if (!body || body.confirmation !== 'DELETE MY ACCOUNT' || typeof body.code !== 'string' || !/^\d{6,10}$/.test(body.code)) {
            return reply({ error: '请填写邮箱验证码并确认。' }, 400);
        }

        const userClient = createClient(supabaseUrl, publicKey, {
            global: { headers: { Authorization: authorization } },
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const { data: { user }, error: userError } = await userClient.auth.getUser(authorization.slice(7));
        if (userError || !user?.email) return reply({ error: '登录已失效，请重新登录。' }, 401);

        const admin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const { data: roles, error: rolesError } = await admin.from('user_roles')
            .select('role').eq('user_id', user.id);
        if (rolesError) return reply({ error: '注销服务暂不可用，请联系 RinLit。' }, 503);
        if (roles?.some(role => role.role === 'MASTER')) {
            return reply({ error: '当前账户无法在此注销，请联系 RinLit。' }, 409);
        }
        const { count: pluginCount, error: pluginError } = await admin.schema('cw').from('cw_plugins')
            .select('id', { count: 'exact', head: true }).eq('owner_id', user.id);
        if (pluginError) return reply({ error: '注销服务暂不可用，请联系 RinLit。' }, 503);
        if ((pluginCount || 0) > 0) {
            return reply({ error: '请先转让或移除名下插件。' }, 409);
        }

        const otpClient = createClient(supabaseUrl, publicKey, {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const { data: verified, error: verifyError } = await otpClient.auth.verifyOtp({
            email: user.email, token: body.code, type: 'email',
        });
        if (verifyError || verified.user?.id !== user.id) {
            return reply({ error: '验证码无效或已过期。' }, 403);
        }

        const { error: commentError } = await userClient.schema('cw')
            .from('cw_plugin_rating_comments').delete().eq('user_id', user.id);
        if (commentError) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);

        const galleryIds = await admin.from('gallery_items').select('id').eq('user_id', user.id);
        if (galleryIds.error) return reply({ error: '注销服务暂不可用，请联系 RinLit。' }, 503);
        const itemIds = (galleryIds.data || []).map(item => item.id).filter(Boolean);
        if (itemIds.length) {
            const { error } = await admin.from('gallery_item_moderation_requests').delete().in('gallery_item_id', itemIds);
            if (error) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
            const { error: tagsError } = await admin.from('gallery_item_tags').delete().in('gallery_item_id', itemIds);
            if (tagsError) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
            const { error: favoritesError } = await admin.from('gallery_favorites').delete().in('gallery_item_id', itemIds);
            if (favoritesError) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
            const { error: itemsError } = await admin.from('gallery_items').delete().in('id', itemIds);
            if (itemsError) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        }
        for (const [table, column] of [
            ['gallery_item_moderation_requests', 'user_id'],
            ['gallery_favorites', 'user_id'],
        ] as const) {
            const { error } = await admin.from(table).delete().eq(column, user.id);
            if (error) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        }

        for (const [table, column] of [
            ['cw_plugins_rating', 'user_id'],
            ['cw_publish_tokens', 'owner_id'],
            ['cw_plugins_moderation_requests', 'user_id'],
        ] as const) {
            const { error } = await admin.schema('cw').from(table).delete().eq(column, user.id);
            if (error) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        }

        for (const [table, column] of [
            ['user_roles', 'user_id'],
            ['profiles', 'id'],
        ] as const) {
            const { error } = await admin.from(table).delete().eq(column, user.id);
            if (error) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        }

        const storageFiles = await listGalleryFiles(admin, user.id);
        if (storageFiles === null) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        if (storageFiles.length) {
            const { error: storageError } = await admin.storage.from('gallery').remove(storageFiles);
            if (storageError) return reply({ error: '账户尚未注销，请稍后重试。' }, 503);
        }

        const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
        if (deleteError) return reply({ error: '账户尚未注销，请稍后重试或联系 RinLit。' }, 409);
        return reply({ deleted: true });
    } catch {
        return reply({ error: '账户注销未完成，请稍后重试。' }, 503);
    }
};

async function listGalleryFiles(admin: ReturnType<typeof createClient>, prefix: string): Promise<string[] | null> {
    const files: string[] = [];
    const walk = async (path: string): Promise<boolean> => {
        const { data, error } = await admin.storage.from('gallery').list(path, { limit: 1000 });
        if (error) return false;
        for (const entry of data || []) {
            const fullPath = `${path}/${entry.name}`;
            if (entry.id) {
                files.push(fullPath);
            } else if (!(await walk(fullPath))) {
                return false;
            }
        }
        return true;
    };
    return (await walk(prefix)) ? files : null;
}
