const { createClient } = require('@supabase/supabase-js');

const BUCKET_NAME = 'product-images';
let client = null;

function getClient() {
  if (client) return client;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in environment');
  }

  client = createClient(supabaseUrl, supabaseKey);
  return client;
}

async function uploadProductImage(file, businessId) {
  const supabase = getClient();
  const safeName = (file.originalname || 'image').replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = `biz-${businessId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;

  const { error } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(filePath, file.buffer, {
      contentType: file.mimetype || 'application/octet-stream',
      upsert: false,
    });

  if (error) throw error;

  const { data } = supabase.storage
    .from(BUCKET_NAME)
    .getPublicUrl(filePath);

  return data.publicUrl;
}

module.exports = { uploadProductImage };