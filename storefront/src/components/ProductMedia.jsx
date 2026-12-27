import {useState} from 'react';
import {imageUrls, monogram} from '../utils/media.js';

function Photo({urls, priority, name, sku, onFailure, decorative}) {
  const [index, next] = useState(0);
  const src = urls[index];
  if (!src) return <span className="pmedia-fallback" aria-hidden="true">
    <span className="pmedia-mono">{monogram(name,sku)}</span>
  </span>;
  return <img key={src} src={src} alt={decorative ? '' : name || ''} loading={priority ? 'eager' : 'lazy'}
    decoding="async" fetchpriority={priority ? 'high' : 'auto'}
    onError={() => {onFailure?.(src); next(i => i + 1);}}/>;
}

export default function ProductMedia({p, ratio='card', className='', priority=false, index=0, urls=imageUrls(p), onFailure, decorative=false}) {
  const ordered = [...urls.slice(index), ...urls.slice(0,index)];
  return <div className={'pmedia pmedia-' + ratio + ' ' + className}>
    <Photo onFailure={onFailure} key={JSON.stringify([p.sku,ordered])} urls={ordered} priority={priority} name={p.name} sku={p.sku} decorative={decorative}/>
  </div>;
}
