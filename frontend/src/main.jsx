import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
// THU TU QUAN TRONG: tokens (bien thiet ke) PHAI nap TRUOC styles.css, neu
// khong cac bien --accent/--ink dung trong styles.css se khong duoc resolve
// o lan paint dau (FOUC: panel mat mau vien + chu dung font he thong).
import './styles/tokens.css';
import './styles/motion.css';
import './styles.css';
import './styles/luxury.css';

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
