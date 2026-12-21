import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('PhorvaVeilModule', (m) => {
  const veil = m.contract('PhorvaVeil');
  return { veil };
});
