import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

// Let each runtime supply its own client: SSR needs the server's WebSocket transport.
export async function fetchPublishedGalleryItems(supabase: SupabaseClient<Database>, limit?: number) {
  let query = supabase
    .from('gallery_items')
    .select('id,title,description,image_url,width,height,created_at,user_id,status,gallery_item_tags(gallery_tags(id,name)),gallery_favorites(count)')
    .eq('status', 'PUBLISHED')
    .order('created_at', { ascending: false });

  if (limit && limit > 0) query = query.limit(limit);
  return await query;
}
