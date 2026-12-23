import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

import templateTasks from './tasks/index.js';

const k = configVariable('ETHERSCAN_API_KEY'); // env-sourced, no literal key
export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin, templateTasks],
  solidity: {
    profiles: {
      default: {
        version: '0.8.27',
      },
      production: {
        version: '0.8.27',
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    sepolia: {
      type: 'http',
      chainType: 'l1',
      chainId: 11155111,
      url: configVariable('SEPOLIA_RPC_URL'),
      accounts: [configVariable('SEPOLIA_PRIVATE_KEY')],
    },
    // SealedCap live evidence is on BSC testnet (97). RPC defaults to a
    // public endpoint; the deployer key is env-only, never hardcoded.
    // With no key set the network is read-only (no accounts).
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: process.env.BSC_TESTNET_RPC_URL ?? 'https://bsc-testnet-rpc.publicnode.com',
      accounts: process.env.BSC_TESTNET_PRIVATE_KEY
        ? [process.env.BSC_TESTNET_PRIVATE_KEY]
        : [],
    },
    // Mainnet placeholder for the production path — not deployed to,
    // unaudited; see README cost estimate and Limitations before use.
    bscMainnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 56,
      url: process.env.BSC_MAINNET_RPC_URL ?? 'https://bsc-dataseed.binance.org',
      accounts: process.env.BSC_MAINNET_PRIVATE_KEY
        ? [process.env.BSC_MAINNET_PRIVATE_KEY]
        : [],
    },
  },
  verify: {
    etherscan: {
      apiKey: k,
    },
  },
});
