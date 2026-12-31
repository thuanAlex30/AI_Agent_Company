import {useEffect, useState, useRef} from 'react';
import {useCart, useCoupon, useCartGeneration, MAX_QTY, MAX_LINES} from '../store/cart.js';
import {getProductsBySkus, quoteCart} from '../services/api.js';
import {useAuth} from '../store/auth.js';
import {friendlyOrderError, wholeVND} from '../utils/format.js';

export function useBasket(delivery = 'delivery', method = '', ready = true, shippingRevision = 0) {
  const items = useCart();
  const code = useCoupon();
  const generation = useCartGeneration();
  const auth = useAuth();
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const skus = JSON.stringify(items.map(i => i.sku));
  const [products, setProducts] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getProductsBySkus(JSON.parse(skus), { signal, cache: attempt === 0 }).then(map => {
      if (!signal.aborted) setProducts({skus, map, attempt});
    }, () => {
      if (!signal.aborted) setProducts({skus, error: true, attempt});
    });
    return () => controller.abort();
  }, [skus, attempt]);
  const current = products.skus === skus && products.attempt === attempt;
  const refreshing = !current && Boolean(products.map) &&
    (products.skus === skus || items.every(item => products.map.has(item.sku)));
  const loading = items.length && !refreshing && (!current || (!products.map && !products.error));
  const error = current && products.error;
  const rows = items.map(item => {
    const p = products.map?.get(item.sku);
    return {...p, ...item, name:p?.name || item.sku, missing: !p};
  });
  const unavailable = rows.length > MAX_LINES || rows.some(r => r.missing || r.stock === 'out_of_stock' || !Number.isSafeInteger(r.qty) || r.qty < 1 || r.qty > Math.min(MAX_QTY, r.max_quantity ?? MAX_QTY));
  const body = JSON.stringify({items, promo_code:code || undefined,
    shipping_method: delivery === 'delivery' && method || undefined, delivery_type:delivery});
  const key = ready && auth.status !== 'unknown' && items.length && !unavailable && !loading && !refreshing && !error
    ? JSON.stringify([body, attempt, shippingRevision, auth.status, auth.account?.id, generation]) : '';
  const [response, setResponse] = useState({});
  const prices = useRef(null);
  useEffect(() => {

    if (!key) return;
    let live = true;
    const timer = setTimeout(() => {
      setResponse({});
      const request = JSON.parse(body);
      quoteCart(request).then(quote => {
        if (!live) return;
        const lines = new Map(quote.items.map(l => [l.sku,l]));
        const money = value => {
          const amount = wholeVND(value);
          return amount != null && amount >= 0n;
        };
        if (quote.items.length !== lines.size || lines.size !== request.items.length || ![quote.total,quote.subtotal,quote.discount].every(money) ||
          (request.shipping_method && (request.shipping_method !== quote.shipping?.code || !money(quote.shipping.fee))) ||
          request.items.some(i => Number(lines.get(i.sku)?.qty) !== i.qty ||
            !money(lines.get(i.sku)?.unit_price) || !money(lines.get(i.sku)?.line_total))) throw Error();
        const prior = prices.current?.generation === generation ? prices.current.lines : null;
        const changed = quote.items.some(l => prior?.has(l.sku) && prior.get(l.sku) !== wholeVND(l.unit_price));
        prices.current = { generation, lines: new Map(quote.items.map(l => [l.sku, wholeVND(l.unit_price)])) };
        setResponse({key, quote, lines, changed});
      }).catch(e => {
        if (live) setResponse({key, errorCode:e.code, message:e.code === 'OUT_OF_STOCK' ? e.message : e.code ? friendlyOrderError(e) : 'Không thể cập nhật giá.'});
      });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [key, body, generation]);
  const result = key && response.key === key ? response : {};
  const {quote, lines, message} = result;
  const invalid = Boolean(code && quote && (!quote.promo?.applied || quote.promo.code !== code));
  const changed = result.changed || rows.some(r => lines && wholeVND(lines.get(r.sku).unit_price) !== wholeVND(r.price));
  return {items, rows, loading, error, retry, unavailable, code, quote, lines, message, invalid, changed,
    errorCode: result.errorCode,
    pending: refreshing || Boolean(key && !quote && !message), valid: Boolean(quote && !invalid)};
}
