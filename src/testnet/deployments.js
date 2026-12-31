// Public testnet deployment addresses only (generated from deployments.json). No keys or secrets.
// Embedded as a module so the Netlify Server bundle always has it at runtime.
export const DEPLOYMENTS = {
  "updatedAt": "2026-12-31T11:53:18.762Z",
  "note": "Public testnet deployment addresses only. No keys or secrets.",
  "chains": {
    "sepolia": {
      "chainId": 11155111,
      "name": "Ethereum Sepolia",
      "short": "ETH Sepolia",
      "nativeSymbol": "ETH",
      "explorer": "https://sepolia.etherscan.io",
      "deployer": "0x959B6791A47Cb5516Be31759773B99E18E5A7EB2",
      "token": {
        "address": "0x7ebb891a96717c66a6aae61986726a7204eab3e6",
        "name": "LadderLab Test Token",
        "symbol": "LLT",
        "decimals": 18,
        "totalSupply": "10000000"
      },
      "pool": {
        "address": "0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1",
        "type": "MiniPool x*y=k",
        "feeBps": 30,
        "reserveToken": "20000",
        "reserveNative": "0.01",
        "initialPriceNative": 5e-7,
        "swaps": 0
      },
      "txs": {
        "deployToken": "0xfc3bfd721a684e3aa4d569c19c54a0a46cb08c83824b2560d96b5f7b11e069d3",
        "deployPool": "0x02cf0f60cfd5897c8b2b363667c8c10742cf28fd186bac8eab22fa04bacbc9e4",
        "approve": "0x7a0eed5391edbb7f721ee489622436e585f29e747fb61cc2d1c649c16e6316d4",
        "addLiquidity": "0xbef9da8bf5d162fcf0a98fca41a7a876f65a4fde976478cfebca1a4c2318f26a"
      },
      "gasSpentNative": 4.076228716e-8,
      "balanceAfter": 0.03999995923771284,
      "deployedAt": "2026-12-31T11:48:50.780Z"
    },
    "bsc": {
      "chainId": 97,
      "name": "BNB Smart Chain Testnet",
      "short": "BNB Testnet",
      "nativeSymbol": "tBNB",
      "explorer": "https://testnet.bscscan.com",
      "deployer": "0x959B6791A47Cb5516Be31759773B99E18E5A7EB2",
      "token": {
        "address": "0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1",
        "name": "LadderLab Test Token",
        "symbol": "LLT",
        "decimals": 18,
        "totalSupply": "10000000"
      },
      "txs": {
        "deployToken": "0xf3c58d9c2cba6a7a4479d9092c85f3d816543c59e509d87e9633854d79d9036a",
        "deployPool": "0xfafddf71df4218370d0658bfd4ae32489907ed035f32997cd918b53215a6f4c6",
        "approve": "0xd13c379d6b7f6ccfd20c85b0ecfe19bd2407441530bc440afcbd79f2aa09dc14",
        "addLiquidity": "0x3fd3bd1bfa3521dfc09190f03f711540d162654045db3c2067a8460ac527c754"
      },
      "pool": {
        "address": "0x1b6679a51229dd1e8971507df584be9d2afc4105",
        "type": "MiniPool x*y=k",
        "feeBps": 30,
        "reserveToken": "20000",
        "reserveNative": "0.0002",
        "initialPriceNative": 1e-8,
        "swaps": 0
      },
      "gasSpentNative": 0.0000917202,
      "balanceAfter": 0.00068099435,
      "deployedAt": "2026-12-31T11:51:03.658Z"
    },
    "solana": {
      "chainId": "devnet",
      "name": "Solana Devnet",
      "short": "Solana Devnet",
      "nativeSymbol": "SOL",
      "explorer": "https://explorer.solana.com?cluster=devnet",
      "deployer": "C1DAUHKyh4EdUG2u861T7P6aRCKvWSYWjkSbBAMqTeEt",
      "token": {
        "address": "GUKwhppytCZGNkgcn36kgfc6CX7XiRPjuUaicqM5PnxC",
        "name": "LadderLab Test Token",
        "symbol": "LLT",
        "decimals": 6,
        "totalSupply": "10000000",
        "tokenProgram": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
      },
      "pool": {
        "type": "liquidity vault (scripted x*y=k, atomic SOL<->LLT transfers)",
        "vault": "HFqoDnTEvYQudftjBfGERuP2QtdudgrH9QCuHcB62SQT",
        "vaultTokenAccount": "5bP47zyMkHHQRdeJWk1pGE1NrhQTunhUjGurCkKTS3Fc",
        "mainTokenAccount": "53piXh1Zcaf3E51e5wyM5U3j1RdwK9bH6PFE7pkADHTo",
        "feeBps": 30,
        "reserveToken": "20000",
        "reserveNativeLamports": "19670400",
        "reserveNative": "0.0196704",
        "rentExemptLamports": "329600",
        "initialPriceNative": 9.8352e-7
      },
      "txs": {
        "createMint": "2TRyYZNbq9KCfGrym6iYKz9BcvWzgMKp5whXN2nPjbCbWkm7WSbBrczwbcw2xCQzhkJAsEpeviHBnvGor7rkGhWp",
        "createTokenAccounts": "22QxSJj63qU29kFH7AvqCq6cHJQtFpzrhcQEpvefuKR6UDdAka7XXpMrX2fHgix3EiDhe5C34vEuDSELwW26jTfB",
        "mintSupply": "5CCCeX8LXvjnJc1YPEgNJowLytbbeXNZnmz76SjXua5aCe29dXwo4j1U21JVF8o6twQo2kAvWU22HbCynAW5r9AV",
        "fundVault": "5Kwijheu9TCyRSdDqnEtPVYUSzcgVGhYwYs36R1afQ8Vcudki4qCd41F48QUoCBK76hwZBCB7sCqBpLNZdYbMNoD",
        "explorer": {
          "createMint": "https://explorer.solana.com/tx/2TRyYZNbq9KCfGrym6iYKz9BcvWzgMKp5whXN2nPjbCbWkm7WSbBrczwbcw2xCQzhkJAsEpeviHBnvGor7rkGhWp?cluster=devnet",
          "createTokenAccounts": "https://explorer.solana.com/tx/22QxSJj63qU29kFH7AvqCq6cHJQtFpzrhcQEpvefuKR6UDdAka7XXpMrX2fHgix3EiDhe5C34vEuDSELwW26jTfB?cluster=devnet",
          "mintSupply": "https://explorer.solana.com/tx/5CCCeX8LXvjnJc1YPEgNJowLytbbeXNZnmz76SjXua5aCe29dXwo4j1U21JVF8o6twQo2kAvWU22HbCynAW5r9AV?cluster=devnet",
          "fundVault": "https://explorer.solana.com/tx/5Kwijheu9TCyRSdDqnEtPVYUSzcgVGhYwYs36R1afQ8Vcudki4qCd41F48QUoCBK76hwZBCB7sCqBpLNZdYbMNoD?cluster=devnet"
        }
      },
      "balanceAfter": "0.0779153",
      "deployedAt": "2026-12-31T11:53:18.759Z"
    }
  }
};
