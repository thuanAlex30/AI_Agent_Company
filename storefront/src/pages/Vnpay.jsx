import {useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {useCart} from '../store/cart.js';
import {fmtVND} from '../utils/format.js';
import usePageMeta from '../hooks/usePageMeta.js';
import Icon from '../components/ui/Icon.jsx';

const statuses = {
  pending:'Chờ thanh toán', success:'Thanh toán thử thành công',
  cancelled:'Đã hủy thanh toán', failed:'Thanh toán không thành công',
  expired:'Đã hết thời gian thanh toán',
};
const methods = {
  auto:['Chọn tại VNPAY','Xem các phương thức trên cổng thanh toán'],
  VNPAYQR:['Quét mã VNPAY-QR','Ứng dụng ngân hàng hoặc ví điện tử'],
  VNBANK:['Ngân hàng nội địa','Thẻ hoặc tài khoản ngân hàng Việt Nam'],
  INTCARD:['Thẻ quốc tế','Thanh toán bằng thẻ quốc tế'],
  link01:['Lưu thẻ nội địa','Thanh toán và lưu thẻ thử cho lần sau'],
  link02:['Lưu thẻ quốc tế','Thanh toán và lưu thẻ thử cho lần sau'],
  token:['Dùng thẻ đã lưu','Thanh toán bằng thẻ thử đã liên kết'],
  installment:['Trả góp qua thẻ','Xem kỳ hạn và phí theo ngân hàng'],
};
const payChannels = ['auto','VNPAYQR','VNBANK','INTCARD'];
const frequencies = {MONTHLY:'Hàng tháng', WEEKLY:'Hàng tuần'};
const sandbox = 'https://sandbox.vnpayment.vn';
const refPattern = /^[0-9a-f]{32}$/;
const sampleCustomer = {
  forename:'An', surname:'Nguyen', mobile:'0900000000',
  email:'demo@example.com', address:'123 Duong Mau', city:'Ha Noi',
};

async function request(path,body) {
  const response = await fetch('/api/public/vnpay/'+path,{
    cache:'no-store',signal:AbortSignal.timeout(12000),
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}),
  });
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result?.ok) throw Error(result?.error?.message || 'Không thể truy cập phiên thanh toán thử.');
  return result.data;
}

function gatewayDestination(intent,channel) {
  if (!refPattern.test(intent.ref)) throw Error('Mã phiên không hợp lệ.');
  if (intent.launch === true && channel === 'token') return '/api/public/vnpay/launch/'+intent.ref;
  if (!intent.url) return null;
  const url = new URL(intent.url);
  const pay = payChannels.includes(channel) && url.pathname === '/paymentv2/vpcpay.html';
  const link = ['link01','link02'].includes(channel) && url.pathname.startsWith('/token_ui/');
  if (url.origin !== sandbox || (!pay && !link)) throw Error('Địa chỉ cổng thử nghiệm không hợp lệ.');
  return url.href;
}

function submitInstallment(details) {
  const fields = ['ispTxnId','dataKey','tmnCode'];
  if (fields.some(name=>typeof details[name] !== 'string' || !details[name])) {
    throw Error('Thiếu thông tin chuyển đến cổng trả góp.');
  }
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = sandbox+'/isp-svc/payment/pay';
  form.hidden = true;
  for (const name of fields) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = details[name];
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

function paymentDate(value) {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(value || '');
  if (!parts) return '';
  const [,year,month,day,hour,minute,second] = parts;
  return `${day}/${month}/${year} ${hour}:${minute}:${second} (GMT+7)`;
}

function Installments({local,plans,error,retry,planId,selectPlan,disabled}) {
  return <fieldset className="vn-fieldset" disabled={disabled} aria-busy={!plans && !error}>
    <legend>Chọn kỳ hạn trả góp</legend>
    {local && <p className="vn-help">Kỳ hạn và mức phí bên dưới là dữ liệu mẫu.</p>}
    {error ? <div className="alert err" role="alert">
      {error} <button type="button" className="ui-btn btn-ghost" onClick={retry}>Tải lại kỳ hạn</button>
    </div> : !plans ? <p role="status">Đang tìm kỳ hạn…</p> : !plans.length ?
      <p role="status">Giỏ hàng hiện chưa đủ điều kiện trả góp.</p> : <div className="vn-options">
        {plans.map(plan=><label className="vn-option" key={plan.id}>
          <input type="radio" name="vn-plan" value={plan.id}
            checked={String(plan.id) === String(planId)} onChange={()=>selectPlan(plan.id)}/>
          <span>
            <strong>{plan.issuerName || plan.issuerCode} · {plan.scheme}</strong>
            <small>{plan.periods} kỳ{frequencies[plan.frequency] ? ' · '+frequencies[plan.frequency] : ''}</small>
            <small>{fmtVND(plan.recurringAmount)} / kỳ</small>
            <small>Phí {fmtVND(plan.fee)} · Tổng {fmtVND(plan.total)}</small>
          </span>
        </label>)}
      </div>}
    {!local && plans?.length > 0 && <p className="vn-help">
      Phiên thử gửi thông tin khách hàng mẫu. Chỉ dùng thẻ thử nghiệm tại cổng VNPAY.
    </p>}
  </fieldset>;
}

export default function Vnpay() {
  usePageMeta('Thanh toán thử VNPAY');
  const [params,setParams] = useSearchParams();
  const ref = params.get('ref') || '';
  const items = useCart();
  const input = ref ? '' : JSON.stringify(items.map(({sku,qty})=>({sku,qty})));
  const [version,refresh] = useState(0);
  const [snapshot,show] = useState(null);
  const viewKey = JSON.stringify([ref,input,version]);
  const data = snapshot?.key === viewKey ? snapshot.value : null;
  const [loadError,setLoadError] = useState(null);
  const error = loadError?.key === viewKey ? loadError.message : '';
  const [actionError,setActionError] = useState(null);
  const [notice,setNotice] = useState(null);
  const [busy,setBusy] = useState(false);
  const [choice,setChoice] = useState('auto');
  const [consent,setConsent] = useState(false);
  const [planId,setPlanId] = useState('');
  const [plansVersion,refreshPlans] = useState(0);
  const [planSnapshot,setPlanSnapshot] = useState(null);
  const lock = useRef(false);
  const attempt = useRef(null);

  const local = data?.mode === 'local';
  const pending = data?.state === 'pending';
  const channels = (data?.channels ?? ['auto']).filter(key=>Object.hasOwn(methods,key) &&
    (key !== 'token' || data?.hasToken));
  const channel = channels.includes(choice) ? choice : channels[0];
  const linking = channel === 'link01' || channel === 'link02';
  const choosingPlan = !ref && Boolean(data) && channel === 'installment';
  const planKey = JSON.stringify([viewKey,plansVersion]);
  const planResult = planSnapshot?.key === planKey ? planSnapshot : null;
  const plans = planResult?.plans;
  const selectedPlan = plans?.find(plan=>String(plan.id) === String(planId));
  const canReconcile = ref && data?.mode === 'sandbox' && payChannels.includes(data.channel ?? 'auto') &&
    (pending || data.state === 'expired');

  useEffect(()=>{
    let live = true;
    let timer;
    async function load() {
      try {
        if (ref && !refPattern.test(ref)) throw Error('Mã phiên không hợp lệ.');
        let next;
        if (ref) {
          next = await request('status/'+ref);
        } else {
          const [config,quote] = await Promise.all([request('config'),request('quote',{items:JSON.parse(input)})]);
          next = {...config,...quote};
        }
        if (!live) return;
        show({key:viewKey,value:next});
        setLoadError(null);
        if (next.mode === 'sandbox' && next.state === 'pending') timer = setTimeout(load,10000);
      } catch(e) {
        if (live) setLoadError({key:viewKey,message:e.message});
      }
    }
    load();
    return ()=>{live = false; clearTimeout(timer);};
  },[input,ref,viewKey]);

  useEffect(()=>{
    if (!choosingPlan) return;
    let live = true;
    request('plans',{items:JSON.parse(input)}).then(
      result=>{if (live) setPlanSnapshot({key:planKey,plans:result.plans});},
      error=>{if (live) setPlanSnapshot({key:planKey,error:error.message});},
    );
    return ()=>{live = false;};
  },[choosingPlan,input,planKey]);

  async function act(task) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await task();
    } catch(e) {
      setActionError({key:viewKey,message:e.message});
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function startPayment() {
    return act(async()=>{
      const payload = {
        items:JSON.parse(input),expectedTotal:data.total,channel,
        ...(linking ? {consent} : {}),
        ...(choosingPlan ? {planId:String(selectedPlan.id),...(!local ? {customer:sampleCustomer} : {})} : {}),
      };
      const key = JSON.stringify(payload);
      if (attempt.current?.key !== key) attempt.current = {key,id:crypto.randomUUID()};
      const intent = await request('create',{...payload,requestId:attempt.current.id});
      const destination = gatewayDestination(intent,channel);
      if (intent.form && (local || channel !== 'installment')) throw Error('Phiên trả góp không hợp lệ.');
      if (intent.form) submitInstallment(intent.form);
      attempt.current = null;
      setParams({ref:intent.ref},{replace:true});
      if (destination) window.location.assign(destination);
    });
  }

  function retryStatus() {
    setActionError(null);
    setNotice(null);
    refresh(value=>value+1);
  }

  function simulate(outcome) {
    return act(async()=>{
      await request('simulate',{ref,outcome});
      retryStatus();
    });
  }

  function reconcile() {
    return act(async()=>{
      await request('reconcile',{ref});
      refresh(value=>value+1);
      setNotice({ref,message:'Đã kiểm tra lại trạng thái với VNPAY.'});
    });
  }

  function forget(revoke = false) {
    return act(async()=>{
      await request('forget',{revoke});
      if (choice === 'token') setChoice('auto');
      retryStatus();
      setNotice({ref:'',message:revoke?'VNPAY Sandbox đã xác nhận hủy liên kết.':'Đã xóa liên kết thẻ thử trên trình duyệt này.'});
    });
  }

  const paidAt = paymentDate(data?.payDate);
  const disablePayment = busy || !channel || (linking && !consent) || (choosingPlan && !selectedPlan);
  return <div className="cf-page vn-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/gio">Giỏ hàng</Link> / Thanh toán thử</nav>
    <section className="vn-panel">
      <div className="vn-top"><strong>VNPAY</strong><span>{data ? (local?'Mô phỏng nội bộ':'Sandbox'):'Thanh toán thử'}</span></div>
      <h1 aria-live="polite">{statuses[data?.state] || 'Thanh toán thử VNPAY'}</h1>
      <p>Chỉ thử quy trình thanh toán tiền món. Không trừ tiền thật, không tạo đơn bán hàng và không thay đổi giỏ hàng hay tồn kho.</p>
      {(error || actionError?.key === viewKey) && <div className="alert err" role="alert">
        {error || actionError.message}
        {(error || !ref) && <button type="button" className="ui-btn btn-ghost" onClick={retryStatus}>Tải lại</button>}
      </div>}
      {!data && !error && <p role="status">Đang kiểm tra…</p>}
      {data && <>
        <ul aria-label="Món đã chọn">{data.items.map(item=><li key={item.sku}>
          <span>{item.qty} × {item.name}</span><strong>{fmtVND(item.line_total)}</strong>
        </li>)}</ul>
        <div className="vn-total"><span>Tổng tiền món</span><strong>{fmtVND(data.amount ?? data.total)}</strong></div>
        {!ref && <>
          <fieldset className="vn-fieldset" disabled={busy}>
            <legend>Chọn phương thức thanh toán</legend>
            <div className="vn-options">{channels.map(key=><label className="vn-option" key={key}>
              <input type="radio" name="vn-channel" value={key} checked={channel === key}
                onChange={()=>{setChoice(key);setConsent(false);setActionError(null);}}/>
              <span><strong>{methods[key][0]}</strong><small>{methods[key][1]}</small></span>
            </label>)}</div>
            {!channels.length && <p role="status">Chưa có phương thức thanh toán khả dụng.</p>}
          </fieldset>
          {linking && <label className="vn-consent">
            <input type="checkbox" checked={consent} disabled={busy} onChange={event=>setConsent(event.target.checked)}/>
            <span>Tôi đồng ý lưu mã liên kết thẻ thử cho phiên trên trình duyệt này, tối đa 30 phút.</span>
          </label>}
          {data.hasToken && <div className="vn-token">
            <p>Trình duyệt này đang có liên kết thẻ thử.</p>
            {!local && <button type="button" className="ui-btn btn-ghost" disabled={busy} onClick={()=>forget(true)}>Hủy liên kết tại VNPAY Sandbox</button>}
            <button type="button" className="ui-btn btn-ghost" disabled={busy} onClick={()=>forget()}>Xóa liên kết trên trình duyệt</button>
          </div>}
          {notice?.ref === '' && <p role="status">{notice.message}</p>}
          {choosingPlan && <Installments local={local} plans={plans} error={planResult?.error}
            retry={()=>refreshPlans(value=>value+1)} planId={planId} selectPlan={setPlanId} disabled={busy}/>}
          <button type="button" className="ui-btn btn-primary" disabled={disablePayment} onClick={startPayment}>
            {busy?'Đang xử lý…':local?'Mở cổng mô phỏng':'Tiếp tục đến VNPAY Sandbox'} <Icon name="arrowRight" size={16}/>
          </button>
          {!local && <p className="vn-help">Chỉ nhập thông tin và thẻ thử nghiệm khi chuyển đến VNPAY Sandbox.</p>}
        </>}
        {ref && <dl className="vn-receipt">
          <div><dt>Mã phiên</dt><dd>{ref}</dd></div>
          {data.channel && <div><dt>Phương thức</dt><dd>{methods[data.channel]?.[0] ?? data.channel}</dd></div>}
          {data.transaction && <div><dt>Mã giao dịch</dt><dd>{data.transaction}</dd></div>}
          {data.code && <div><dt>Mã phản hồi</dt><dd>{data.code}</dd></div>}
          {data.bank && <div><dt>Ngân hàng</dt><dd>{data.bank}</dd></div>}
          {paidAt && <div><dt>Thời điểm thanh toán</dt><dd>{paidAt}</dd></div>}
        </dl>}
        {data.linked && <p role="status">Đã lưu liên kết thẻ thử cho trình duyệt này.</p>}
        {data.state==='failed' && local && data.code==='51' && <p>Không đủ số dư trong tài khoản mô phỏng. Bạn có thể thử giao dịch mới.</p>}
        {pending && <p>Hết hạn lúc {new Date(data.expires).toLocaleTimeString('vi-VN')}.</p>}
        {pending && local && <div className="vn-actions">
          <button type="button" className="ui-btn btn-primary" disabled={busy} onClick={()=>simulate('00')}>Thanh toán thành công</button>
          <button type="button" className="ui-btn btn-ghost" disabled={busy} onClick={()=>simulate('51')}>Không đủ số dư</button>
          <button type="button" className="ui-btn btn-ghost" disabled={busy} onClick={()=>simulate('24')}>Hủy giao dịch</button>
        </div>}
        {pending && !local && <p role="status">Đang chờ VNPAY xác nhận. Kết quả sẽ tự cập nhật.</p>}
        {canReconcile && <>
          {notice?.ref === ref && <p role="status">{notice.message}</p>}
          <button type="button" className="ui-btn btn-ghost" disabled={busy} onClick={reconcile}>
            {busy?'Đang đối soát…':'Đối soát với VNPAY'}
          </button>
        </>}
        {ref && !pending && <button type="button" className="ui-btn btn-ghost" disabled={busy}
          onClick={()=>{setConsent(false);setNotice(null);setParams({},{replace:true});}}>Thử giao dịch mới</button>}
      </>}
      <Link to="/gio">Quay lại giỏ hàng</Link>
    </section>
  </div>;
}
