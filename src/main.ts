import './ui/styles.css';
import { DualModeG2Bridge } from './bridge/g2Bridge';
import { createDualTransportEngine } from './client/standaloneEngine';
import type { ExecuteActionRequest, UserGuardrails } from './domain/types';
import { PulseG2Controller } from './g2/controller';
import { mountCompanionApp } from './ui/companionApp';

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

async function bootstrap(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) return;

  const bridge = await DualModeG2Bridge.connect();
  const engine = await createDualTransportEngine(bridge, API_BASE);
  const controller = new PulseG2Controller(bridge, engine);

  mountCompanionApp(appRoot, bridge, controller, {
    getTransportMode() {
      return engine.getTransportMode();
    },
    async injectTelegramAlert(custom) {
      return engine.injectTelegramAlert(custom);
    },
    async rotatePairCode() {
      await engine.rotatePairCode();
      const fresh = await engine.fetchSignals(false);
      await controller.applyUpdatedBundle(fresh, false);
    },
    async connectTelegramToken(botToken: string, chatId?: string) {
      const res = await engine.connectTelegramToken(botToken, chatId);
      if (res.ok) {
        const fresh = await engine.fetchSignals(true);
        await controller.applyUpdatedBundle(fresh, false);
      }
      return res;
    },
    async updateGuardrails(patch: Partial<UserGuardrails>) {
      return engine.updateGuardrails(patch);
    },
    async setWatchedWallet(address: string | null, label?: string) {
      return engine.setWatchedWallet(address, label);
    },
    async executeDirectAction(payload: ExecuteActionRequest) {
      const receipt = await engine.executeAction(payload);
      const fresh = await engine.fetchSignals(false);
      await controller.applyUpdatedBundle(fresh, false);
      return receipt;
    },
  });

  await controller.initialize();

  const pollTimer = window.setInterval(async () => {
    if (document.hidden) return;
    try {
      const fresh = await engine.fetchSignals(false);
      await controller.applyUpdatedBundle(fresh, false);
    } catch {
      // Resiliently retain cached state
    }
  }, 25_000);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(pollTimer);
    controller.dispose();
  });
}

void bootstrap();
