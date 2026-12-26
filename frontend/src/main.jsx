import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
// THU TU QUAN TRONG: tokens (bien thiet ke) PHAI nap TRUOC styles.css, neu
// khong cac bien --accent/--ink dung trong styles.css se khong duoc resolve
// o lan paint dau (FOUC: panel mat mau vien + chu dung font he thong).
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/motion.css';
import './styles.css';
import './styles/luxury.css';
// Button Experience 2.0: lop nang cap sau luxury.css de giu dung thu tu uu tien.
import './styles/buttons.css';
import './styles/workspace.css';

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
