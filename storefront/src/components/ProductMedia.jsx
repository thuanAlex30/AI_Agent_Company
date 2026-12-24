// components/ProductMedia.jsx — Khung hinh san pham.
//
// Chi hien ANH THAT tu API (products.images_json, da chuan hoa qua utils/media.js).
// Khi san pham chua co anh: hien mot placeholder TOI GIAN co chu dich (o nen trung
// tinh + monogram ten san pham), KHONG ve minh hoa ly/tach/banh gia lam anh.
// Ly do: hinh ve tay trong khi DB khong co anh tao cam giac "da co anh san pham",
// trong khi do la hinh tuong trung cho moi SKU cung danh muc.
//
// Tai sao la <img> that (khong phai background-image): anh san pham la noi dung,
// can alt + kich thuoc co dinh de khong day layout (CLS). Khung ngoai giu ty le
// co dinh truoc khi anh tai xong.
import { useEffect, useState } from 'react';
import { imageUrls, monogram } from '../utils/media.js';

/**
 * @param {{p:object, ratio?:'card'|'square'|'thumb'|'hero'|'wide', className?:string,
 *          priority?:boolean, index?:number}} props
 *   priority: anh dau tien tren trang -> eager + fetchpriority high; con lai lazy.
 *   index: chon anh thu n trong danh sach (gallery).
 */
export default function ProductMedia({ p, ratio = 'card', className = '', priority = false, index = 0 }) {
  // Lấy đủ danh sách ảnh thật để `index` (gallery ở Detail) chọn đúng ảnh;
  // index vượt phạm vi thì rơi về ảnh đầu, không lỗi. imageUrls() chỉ trả
  // 1 ảnh duy nhất khi sản phẩm không có dữ liệu ảnh thật (xem media.js).
  const urls = imageUrls(p, 5);
  const safeIndex = Math.min(Math.max(Number(index) || 0, 0), Math.max(urls.length - 1, 0));
  const src = urls[safeIndex] || urls[0] || '';
  const [failed, setFailed] = useState(false);

  // Doi san pham/URL => cho phep thu lai anh moi.
  useEffect(() => { setFailed(false); }, [src]);

  const show = src && !failed;
  const alt = p && p.name ? p.name : '';

  return (
    <div className={`pmedia pmedia-${ratio} ${className}`.trim()}>
      {show ? (
        <img
          src={src}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onError={() => setFailed(true)}
        />
      ) : (
        // Placeholder: khong co anh. Day la mot TAM GIAY duoc thiet ke co chu
        // dich (nen am theo danh muc + nhan chu ngan), KHONG phai minh hoa mon
        // va KHONG gia lam anh san pham.
        <span className={'pmedia-fallback pmedia-plate' + (p && p.category ? ` is-${String(p.category).slice(0, 12)}` : '')} aria-hidden="true">
          <span className="pmedia-mono">{monogram(alt, p && p.sku)}</span>
          <span className="pmedia-plate-l">Chưa có ảnh</span>
        </span>
      )}
    </div>
  );
}
