import Home from './Home.jsx';
export default function DemoFb({toast}) {
  return <>
    <div className="demo-note" role="note">BizOps Café · Dữ liệu minh họa</div>
    <Home toast={toast}/>
  </>;
}
