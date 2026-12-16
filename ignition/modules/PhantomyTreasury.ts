import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('PhantomyTreasuryModule', (m) => {
  const agent = m.getParameter('agent');
  const treasury = m.contract('PhantomyTreasury', [agent]);
  return { treasury };
});
