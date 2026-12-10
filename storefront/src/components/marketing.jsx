// components/marketing.jsx — khoi giao dien dung chung cho cac trang marketing
// (Landing, NenTang, AiAgent). Chi trinh bay thong tin da xac minh tu source code
// va contract cua san pham; khong bia so lieu, khach hang hay chung nhan.
import { Link } from 'react-router-dom';
import Icon from './ui/Icon.jsx';
import useReveal from '../hooks/useReveal.js';

/** Phan tu hien dan khi cuon (ton trong prefers-reduced-motion qua useReveal). */
export function Reveal({ children, className = '', id, as: Tag = 'div', ...rest }) {
  const ref = useReveal();
  return <Tag ref={ref} id={id} className={'reveal scroll-mt ' + className} {...rest}>{children}</Tag>;
}

/** Nhan nho phia tren tieu de section. */
export function Eyebrow({ children, tone = 'accent' }) {
  return <span className={'m-eyebrow m-eyebrow-' + tone}>{children}</span>;
}

/** Tieu de section + mo ta + hanh dong (CTA phu). */
export function SectionHead({ eyebrow, title, desc, actions, center = false, id }) {
  return (
    <div className={'m-sechead' + (center ? ' is-center' : '')} id={id}>
      {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
      <h2 className="m-h2">{title}</h2>
      {desc ? <p className="m-lead">{desc}</p> : null}
      {actions ? <div className="m-sechead-actions">{actions}</div> : null}
    </div>
  );
}

/** The tinh nang co icon, tieu de, mo ta va (tuy chon) danh sach gia tri. */
export function FeatureCard({ icon, title, desc, points, to, href, tone = 'accent' }) {
  const body = (
    <>
      <span className={'m-fcard-ico m-tone-' + tone} aria-hidden="true"><Icon name={icon} size={20} /></span>
      <h3>{title}</h3>
      <p>{desc}</p>
      {points && points.length ? (
        <ul className="m-points">
          {points.map((p) => <li key={p}><Icon name="check" size={14} />{p}</li>)}
        </ul>
      ) : null}
      {to || href ? (
        <span className="m-fcard-more">
          Xem chi tiết <Icon name="arrowRight" size={14} />
        </span>
      ) : null}
    </>
  );
  const cls = 'm-fcard' + (to || href ? ' is-link' : '');
  return to
    ? <Link className={cls} to={to}>{body}</Link>
    : href ? <a className={cls} href={href}>{body}</a> : <div className={cls}>{body}</div>;
}

/** Dong thong ke LON: chi dung cho so lieu co that (dem tu source/contract). */
export function Stat({ value, label, hint }) {
  return (
    <div className="m-stat">
      <strong className="num">{value}</strong>
      <span className="m-stat-label">{label}</span>
      {hint ? <small>{hint}</small> : null}
    </div>
  );
}

/** Buoc trong quy trinh (so thu tu + tieu de + mo ta). */
export function FlowStep({ n, title, desc, icon }) {
  return (
    <li className="m-flow-step">
      <span className="m-flow-n" aria-hidden="true">{icon ? <Icon name={icon} size={16} /> : n}</span>
      <strong>{title}</strong>
      <p>{desc}</p>
    </li>
  );
}

/** Bang so sanh "truoc / sau" cho section van de. */
export function ProblemRow({ problem, solution }) {
  return (
    <div className="m-prob">
      <div className="m-prob-col m-prob-before">
        <span className="m-prob-tag"><Icon name="alert" size={13} /> Trước</span>
        <p>{problem}</p>
      </div>
      <span className="m-prob-arrow" aria-hidden="true"><Icon name="arrowRight" size={16} /></span>
      <div className="m-prob-col m-prob-after">
        <span className="m-prob-tag"><Icon name="check" size={13} /> Với BizOps AI</span>
        <p>{solution}</p>
      </div>
    </div>
  );
}

/** CTA band cuoi trang. */
export function CtaBand({ title, desc, primary, secondary }) {
  return (
    <Reveal className="m-ctaband">
      <div className="m-ctaband-inner">
        <div>
          <h2 className="m-ctaband-h">{title}</h2>
          {desc ? <p>{desc}</p> : null}
        </div>
        <div className="m-ctaband-actions">
          {primary ? <Link className="ui-btn btn-primary ui-btn-lg" to={primary.to} {...(primary.href ? { href: primary.href } : {})}>{primary.label}<Icon name="arrowRight" size={16} /></Link> : null}
          {secondary ? <Link className="ui-btn btn-ghost ui-btn-lg" to={secondary.to}>{secondary.label}</Link> : null}
        </div>
      </div>
    </Reveal>
  );
}

/** Khung minh hoa san pham (dung CSS/SVG — danh dau ro la minh hoa). */
export function MockFrame({ title, children, caption = 'Minh họa giao diện (HTML/CSS) — không phải ảnh chụp sản phẩm thật' }) {
  return (
    <figure className="m-mock">
      <div className="m-mock-bar">
        <span /><span /><span />
        {title ? <span className="m-mock-title">{title}</span> : null}
      </div>
      <div className="m-mock-body">{children}</div>
      {caption ? <figcaption className="m-mock-cap">{caption}</figcaption> : null}
    </figure>
  );
}
