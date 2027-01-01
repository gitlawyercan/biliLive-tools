export declare class BiliResponseError extends Error {
    statusCode?: number;
    code?: number;
    path?: string;
    method?: string;
    rawResponse?: any;
    constructor(message: string, options?: {
        statusCode?: number;
        code?: number;
        path?: string;
        method?: string;
        rawResponse?: any;
    });
}
export declare class CancelError extends Error {
    code: string;
    constructor(message: string);
}
