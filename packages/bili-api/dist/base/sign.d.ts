export declare function encWbi(params: any, img_key: any, sub_key: any): string;
export declare function getWbiKeys(): Promise<{
    img_key: any;
    sub_key: any;
}>;
export declare function WbiSign(params: any): Promise<string>;
