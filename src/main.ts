import './styles.css';
import { GameEngine } from './core/GameEngine';

const app = document.getElementById('app');
if (!app) {
  throw new Error('Missing #app mount element');
}

const engine = new GameEngine(app);
engine.init().catch((err) => {
  console.error('[MISTWILD] Initialization error:', err);
});
