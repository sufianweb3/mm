// Generates throwaway TESTNET-ONLY wallets into .testnet/wallets.json (git-ignored).
// Usage: node scripts/testnet/generate-wallets.mjs [--force]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateEvmWallet, generateSolanaWallet } from './web3-keys.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = path.join(root, '.testnet');
const file = path.join(dir, 'wallets.json');
const force = process.argv.includes('--force');

if (fs.existsSync(file) && !force) {
  const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log('Wallets already exist (use --force to regenerate). Addresses:');
  console.log(JSON.stringify({
    evm: existing.evm?.address,
    solana: existing.solana?.address,
    networks: { evm: ['ethereum-sepolia', 'bsc-testnet'], solana: ['solana-devnet'] },
  }, null, 2));
  process.exit(0);
}

fs.mkdirSync(dir, { recursive: true });
const evm = generateEvmWallet();
const solana = generateSolanaWallet();
const payload = {
  warning: 'TESTNET ONLY. Never fund these wallets with mainnet assets. Never commit this file.',
  createdAt: new Date().toISOString(),
  evm: { address: evm.address, privateKey: evm.privateKey, networks: ['ethereum-sepolia', 'bsc-testnet'] },
  solana: { address: solana.address, secretKey: solana.secretKey, networks: ['solana-devnet'] },
};
fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
console.log('Generated fresh TESTNET-ONLY wallets at .testnet/wallets.json (git-ignored).');
console.log(JSON.stringify({
  evm: evm.address,
  solana: solana.address,
  networks: { evm: ['ethereum-sepolia', 'bsc-testnet'], solana: ['solana-devnet'] },
}, null, 2));
