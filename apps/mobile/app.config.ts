import type { ExpoConfig } from 'expo/config';

const PHOTOS_READ_USAGE_ZH =
  '铁步仅在您主动选择或管理训练战报图片时访问相册，不会扫描或上传您的私人照片。';
const PHOTOS_ADD_USAGE_ZH =
  '铁步需要相册写入权限，用于将您生成的训练战报与透明贴纸 PNG 保存至系统相册。';

const PRIVACY_MANIFESTS = {
  NSPrivacyTracking: false,
  NSPrivacyTrackingDomains: [],
  NSPrivacyCollectedDataTypes: [
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePhoneNumber',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeUserID',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeName',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeHealth',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeFitness',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePreciseLocation',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    },
    {
      NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeProductInteraction',
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAnalytics'],
    },
  ],
  NSPrivacyAccessedAPITypes: [
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
      NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
    },
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
      NSPrivacyAccessedAPITypeReasons: ['C617.1'],
    },
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
      NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
    },
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace',
      NSPrivacyAccessedAPITypeReasons: ['E174.1'],
    },
  ],
};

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
    usesAppleSignIn: true,
    entitlements: {
      'com.apple.developer.healthkit': true,
      'com.apple.developer.applesignin': ['Default'],
    },
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      CFBundleAllowMixedLocalizations: true,
      NSHealthShareUsageDescription:
        '铁步需要读取您的运动记录、心率、距离、静息心率、HRV 及体重数据，用于计算肌群恢复度、双轨训练负荷与有氧效率，绝不用于广告或与第三方共享。',
      NSHealthUpdateUsageDescription:
        '若您主动开启回写开关，铁步将把力量训练记录写入 Apple 健康，以帮助闭合您的健身记录圆环。',
      NSPhotoLibraryAddUsageDescription: PHOTOS_ADD_USAGE_ZH,
      NSPhotoLibraryUsageDescription: PHOTOS_READ_USAGE_ZH,
    },
    privacyManifests: PRIVACY_MANIFESTS,
  },
  android: {
    package: 'com.forgestride.app',
    backgroundColor: '#0A0B0E',
  },
  plugins: [
    'expo-router',
    'expo-apple-authentication',
    [
      'expo-media-library',
      {
        photosPermission: PHOTOS_READ_USAGE_ZH,
        savePhotosPermission: PHOTOS_ADD_USAGE_ZH,
      },
    ],
    [
      'expo-notifications',
      {
        enableRemoteNotifications: false,
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
};

export default config;
