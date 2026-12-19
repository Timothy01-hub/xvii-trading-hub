import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {BackgroundVideo} from './components/BackgroundVideo';

createRoot(document.getElementById('root')!).render(<><BackgroundVideo /><App /></>);
