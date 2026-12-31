// Deploy the LadderLab SPL test token + scripted liquidity vault on Solana devnet.
// TESTNET ONLY. Keys stay in the git-ignored `.testnet/wallets.json`.
// Usage: node scripts/testnet/deploy-solana.mjs
import { deploySolana } from '../../src/testnet/solana.js';

try {
  const out = await deploySolana();
  if (out.skipped) {
    console.log('Solana devnet already deployed, skipping:', out.deployment.token.address);
  } else {
    const d = out.deployment;
    console.log('Solana devnet deployed:');
    console.log('  mint LLT:', d.token.address);
    console.log('  liquidity vault:', d.pool.vault, '· token account:', d.pool.vaultTokenAccount);
    console.log('  reserves:', d.pool.reserveToken, 'LLT /', d.pool.reserveNative, 'SOL · price', d.pool.initialPriceNative, 'SOL/LLT');
    console.log('  main token account:', d.pool.mainTokenAccount);
    console.log('  txs:', JSON.stringify(d.txs.explorer, null, 2));
    console.log('  balance after:', d.balanceAfter, 'SOL');
  }
} catch (err) {
  console.error('Solana deployment failed:', err.message);
  process.exit(1);
}
