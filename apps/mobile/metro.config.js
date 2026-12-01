const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [monorepoRoot];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// Resolve workspace packages source (TypeScript) without requiring dist/
config.resolver.disableHierarchicalLookup = false;
config.resolver.extraNodeModules = {
  '@yoobic/api-client': path.resolve(monorepoRoot, 'packages/api-client'),
  '@yoobic/shared-types': path.resolve(monorepoRoot, 'packages/shared-types'),
  '@yoobic/validation': path.resolve(monorepoRoot, 'packages/validation'),
};

config.resolver.sourceExts = [...new Set([...(config.resolver.sourceExts || []), 'ts', 'tsx', 'js', 'jsx', 'json'])];

module.exports = config;
