-- Allow JPEG/PNG/HEIC/WebP uploads in restaurant-photos bucket for campaign review photos.
update storage.buckets
set allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png', 'image/heic', 'image/heif']
where id = 'restaurant-photos';
