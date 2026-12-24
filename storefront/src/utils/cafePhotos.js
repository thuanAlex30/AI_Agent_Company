// utils/cafePhotos.js — Bộ ảnh thương mại BizOps Café (Unsplash License, lưu local).
//
// Mỗi ảnh được gán cho MỘT nhóm hàng cụ thể, không dùng chung một ảnh cho
// nhiều SKU khác loại. Kết hợp với `utils/cafePhotoMap.js` để map đúng SKU
// từ catalogue (sku + tên + danh mục + mô tả) -> ảnh cụ thể.
//
// Tất cả file nằm trong /media/cafe/ trên cùng origin, không phụ thuộc CDN
// bên thứ ba lúc chạy, không watermark, không logo thương hiệu khác.

export const CAFE_PHOTOS = {
  // --- Cà phê nóng / cà phê sữa / espresso ---
  hotCoffee: [
    '/media/cafe/photo-1509042239860-f550ce710b93.jpg',
    '/media/cafe/photo-1511920170033-f8396924c348.jpg',
    '/media/cafe/photo-1442512595331-e89e73853f31.jpg',
    '/media/cafe/photo-1514432324607-a09d9b4aefdd.jpg',
    '/media/cafe/photo-1447933601403-0c6688de566e.jpg',
    '/media/cafe/photo-1501339847302-ac426a4a7cbb.jpg',
  ],
  // --- Cà phê đá / cold brew / latte đá ---
  icedCoffee: [
    '/media/cafe/photo-1461023058943-07fcbe16d735.jpg',
    '/media/cafe/photo-1495474472287-4d71bcdd2085.jpg',
    '/media/cafe/photo-1517701604599-bb29b565090c.jpg',
    '/media/cafe/photo-1559056199-641a0ac8b55e.jpg',
    '/media/cafe/photo-1541167760496-1628856ab772.jpg',
  ],
  // --- Trà / trà sữa / trà trái cây ---
  tea: [
    '/media/cafe/photo-1576092768241-dec231879fc3.jpg',
    '/media/cafe/photo-1544787219-7f47ccb76574.jpg',
    '/media/cafe/photo-1556679343-c7306c1976bc.jpg',
    '/media/cafe/photo-1597318181409-cf64d0b5d8a2.jpg',
    '/media/cafe/photo-1564890369478-c89ca6d9cde9.jpg',
  ],
  // --- Đồ uống trái cây / sinh tố / nước giải khát ---
  fruitDrink: [
    '/media/cafe/photo-1551024709-8f23befc6f87.jpg',
    '/media/cafe/photo-1525385133512-2f3bdd039054.jpg',
    '/media/cafe/photo-1572442388796-11668a67e53d.jpg',
  ],
  // --- Bánh ngọt / pastry / bánh kem ---
  pastry: [
    '/media/cafe/photo-1565958011703-44f9829ba187.jpg',
    '/media/cafe/photo-1509440159596-0249088772ff.jpg',
    '/media/cafe/photo-1555507036-ab1f4038808a.jpg',
    '/media/cafe/photo-1549931319-a545dcf3bc73.jpg',
    '/media/cafe/photo-1515823064-d6e0c04616a7.jpg',
  ],
  // --- Bánh mì / sandwich / mặn ---
  banhMi: [
    '/media/cafe/photo-1528735602780-2552fd46c7af.jpg',
    '/media/cafe/photo-1559847844-5315695dadae.jpg',
  ],
  // --- Combo / set món / bàn ăn ---
  combo: [
    '/media/cafe/photo-1512621776951-a57141f2eefd.jpg',
    '/media/cafe/photo-1546069901-ba9599a7e63c.jpg',
    '/media/cafe/photo-1490645935967-10de6ba17061.jpg',
  ],
};

// Ảnh hero chiến dịch: ly cà phê sữa nóng + không khí quán.
export const CAFE_HERO = '/media/cafe/photo-1509042239860-f550ce710b93.jpg';
// Ảnh cho section combo / teabreak.
export const CAFE_COMBO_FEATURE = '/media/cafe/photo-1512621776951-a57141f2eefd.jpg';
export const CAFE_TEABREAK = '/media/cafe/photo-1546069901-ba9599a7e63c.jpg';

export const ALL_CAFE_PHOTOS = Object.values(CAFE_PHOTOS).flat();
