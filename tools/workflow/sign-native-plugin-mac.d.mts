// macOS 原生插件二进制签名与公证脚本类型声明。

export declare const MAC_SIGNING_IDENTITY: string
export declare const AD_HOC_IDENTITY: string
export declare function parseDeveloperIdIdentity(
  output: string,
): { hash: string; name: string } | null
export declare function formatSigningIdentity(identityName: string): string
