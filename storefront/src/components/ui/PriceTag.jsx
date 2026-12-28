// components/ui/PriceTag.jsx — B4 PriceTag: gia goc gach + gia sale
import React from 'react';
import { fmtVND, wholeVND } from '../../utils/format.js';

export default function PriceTag({ price, originalPrice = null, size = 'md', className = '' }) {
  const actual = wholeVND(price);
  const original = wholeVND(originalPrice);
  const hasSale = actual != null && actual >= 0n && original != null && original > actual;
  const off = hasSale ? ((original - actual) * 200n + original) / (2n * original) : 0n;
  return (
    <span className={'ui-price ui-price-' + size + ' ' + className}>
      <span className="ui-price-now">{fmtVND(price)}</span>
      {hasSale ? (
        <>
          <s className="ui-price-old">{fmtVND(originalPrice)}</s>
          <span className="ui-price-off">-{String(off)}%</span>
        </>
      ) : null}
    </span>
  );
}
