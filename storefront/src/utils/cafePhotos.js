// Ảnh local chỉ gắn với SKU và đường dẫn seed đã đối chiếu.
export const CAFE_HERO = '/media/cafe/photo-1495474472287-4d71bcdd2085.jpg';
const seed = {
  'CF-SUA-01': ['/img/cf-sua-01.jpg', '/media/cafe/photo-1509042239860-f550ce710b93.jpg'],
  'BANH-01': ['/img/banh-01.jpg', '/media/cafe/photo-1565958011703-44f9829ba187.jpg'],
  'TRA-DAO-01': ['/img/tra-dao-01.jpg', '', '/media/cafe/photo-1576092768241-dec231879fc3.jpg'],
  'COMBO-SANG': ['/img/combo-sang.jpg', '', '/media/cafe/photo-1512621776951-a57141f2eefd.jpg'],
};
export function seedImage(sku, path) {
  const entry = seed[sku];
  if (!Array.isArray(entry)) return path;
  if (path === entry[0]) return entry[1];
  return path === entry[2] ? '' : path;
}
export const CAFE_PHOTOS = {};
export const ALL_CAFE_PHOTOS = [];
