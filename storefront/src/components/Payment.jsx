import {Link} from 'react-router-dom';
import {fmtVND} from '../utils/format.js';
import Icon from './ui/Icon.jsx';
import '../styles/payment.css';

export function PaymentBrand({vn}) {
  return vn ? <b className="gateway-mark vn-mark"><span>VN</span>PAY</b> :
    <b className="gateway-mark po-mark"><span>pay</span>OS</b>;
}

export function PaymentHeader({vn, mode, title, state}) {
  return <header className="gateway-heading">
    <div><PaymentBrand vn={vn}/>{mode && <span className="gateway-mode">{mode}</span>}</div>
    <h1 aria-live="polite">{state && <span className={'gateway-result '+state}>
      <Icon name={state==='success'?'check':state==='pending'?'clock':'close'} size={22}/>
    </span>}{title}</h1>
    {mode && <p>Không trừ tiền, không tạo đơn hàng.</p>}
  </header>;
}

function Highlands() {
  return <svg className="bill-landscape" aria-hidden="true" viewBox="0 0 420 225" fill="none"
    stroke="currentColor" strokeWidth=".95" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="257" cy="73" r="31" fill="currentColor" fillOpacity=".13"/>
    {Array.from({length:32},(_,i)=><path key={i} transform={'rotate('+i*11.25+' 257 73)'}
      d={i%2?'M257 37v-4':'M257 37v-9'} opacity=".72"/>)}
    <path d="M0 91 51 67 67 70 102 47 124 61 138 59 204 92 222 88 256 99 312 70 332 77 370 58 420 81V155H0Z" fill="#173d33"/>
    <path d="M35 93 101 48 83 68 94 65 56 96m44-23 9-9 26 16m166 12 12-20 4 9 14-4m5 8 34-26-11 14 9-3-20 22M65 29h36m-20-5h35m206 14h36m-23-5h37M146 32q6-3 11 3 3-7 11-6m5 14q5-2 8 2 2-4 7-4"/>
    <path d="M0 127Q59 108 105 82T223 111Q274 128 342 91L420 67V225H0Z" fill="#173d33"/>
    {Array.from({length:7},(_,i)=><path key={i} transform={'translate(0 '+i*5+')'}
      d="M3 130Q69 110 110 85T225 114Q281 128 350 93L420 71" opacity=".62"/>)}
    <path d="M0 96Q87 103 190 146T420 151V225H0Z" fill="#173d33"/>
    {Array.from({length:12},(_,i)=><path key={i} d={'M0 '+(102+i*10)+' Q90 '+(110+i*5)+' 192 '+(149+i*4)+'T420 175'} opacity=".72"/>)}
    <path d="M420 98Q351 99 254 130T70 225H420Z" fill="#173d33"/>
    {Array.from({length:13},(_,i)=><path key={i} d={'M420 '+(104+i*9)+' Q'+(244+i*8)+' '+(114+i*9)+' '+(78+i*24)+' 225'}/>)}
    {[[35,105,1.3],[55,109,.85],[23,102,.72],[354,106,.9],[368,104,1.35],[383,102,.7],[159,138,.6],[149,134,.8]].map(([x,y,k])=>
      <g key={x} transform={'translate('+x+' '+y+') scale('+k+')'} fill="#173d33">
        <path d="M0 0v-43m0-5-5 14 3-1-7 12 5-1-8 13 9-3-10 9 13-2 13 2-10-9 9 3-8-13 5 1-7-12 3 1Z"/>
        <path d="M0-7v-30m-5 25 5-4 6 4m-10-9 4-4 4 4"/>
      </g>)}
  </svg>;
}

export function Bill({items, amount, trial=true}) {
  return <aside className="gateway-bill" aria-label="Tóm tắt thanh toán">
    <Highlands/>
    <div className="bill-hero">
      <span>{trial?'Tổng tiền thử':'Số tiền thanh toán'}</span>
      <strong>{fmtVND(amount)}</strong>
      <i aria-hidden="true">✦</i>
    </div>
    {items && <div className="bill-body">
      <div><strong>Chi tiết món</strong><Link to="/gio">Sửa giỏ hàng</Link></div>
      <ul>{items.map(item=><li key={item.sku}>
        <span>{item.qty}×</span>{item.name}<strong>{fmtVND(item.line_total)}</strong>
      </li>)}</ul>
      <p>Chưa tính ưu đãi và phí giao hàng.</p>
    </div>}
  </aside>;
}
