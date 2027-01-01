export declare const protobufDecode: (buffer: Buffer) => Promise<import("@bufbuild/protobuf").JsonValue>;
/**
 * 将protobuf解析的弹幕转换为xml
 * @param buffer protobuf解析的弹幕
 * @link https://socialsisteryi.github.io/bilibili-API-collect/docs/danmaku/danmaku_xml.html#xml%E6%A0%BC%E5%BC%8F%E7%BB%93%E6%9E%84
 * @link https://socialsisteryi.github.io/bilibili-API-collect/docs/danmaku/danmaku_proto.html#%E8%8E%B7%E5%8F%96%E5%AE%9E%E6%97%B6%E5%BC%B9%E5%B9%95
 */
export declare const protoBufToXml: (buffer: Buffer) => Promise<string>;
