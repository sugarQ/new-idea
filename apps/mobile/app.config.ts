import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: '铁步 ForgeStride',
  slug: 'forgestride',
  version: '0.1.0',
  scheme: 'forgestride',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#0A0B0E',
  ios: {
    bundleIdentifier: 'com.forgestride.app',
    supportsTablet: false,
    infoPlist: {
      NSHealthShareUsageDescription:
        '铁步需要读取您的运动记录、心率、距离、静息心率、HRV 及体重数据，用于计算肌群恢复度、双轨训练负荷与有氧效率，绝不用于广告或与第三方共享。',
      NSHealthUpdateUsageDescription:
        '若您主动开启回写开关，铁步将把力量训练记录写入 Apple 健康，以帮助闭合您的健身记录圆环。',
    },
  },
  android: {
    package: 'com.forgestride.app',
    backgroundColor: '#0A0B0E',
  },
  plugins: ['expo-router'],
  experiments: {
    typedRoutes: true,
  },
};

export default config;
