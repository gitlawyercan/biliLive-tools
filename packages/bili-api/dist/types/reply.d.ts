export interface ReplyListV2Options {
    /** 2 最新，3 热门（默认） */
    mode?: 2 | 3;
    /** 首次为 0，翻页使用上次返回的 cursor.next */
    next?: number;
    /** 每页数量，默认 20 */
    ps?: number;
}
export interface SubReplyListOptions {
    /** 一级评论的 rpid */
    root: number;
    /** 页码，从 1 开始 */
    pn?: number;
    /** 每页数量，默认 20 */
    ps?: number;
}
export interface ReplyItem {
    rpid: number;
    root: number;
    parent: number;
    like: number;
    rcount: number;
    ctime: number;
    member: {
        uname: string;
        [key: string]: any;
    };
    content: {
        message: string;
        [key: string]: any;
    };
    replies?: ReplyItem[] | null;
    [key: string]: any;
}
export interface ReplyListV2Result {
    cursor: {
        next: number;
        is_end: boolean;
        all_count: number;
        mode: number;
        [key: string]: any;
    };
    replies: ReplyItem[] | null;
    [key: string]: any;
}
export interface SubReplyListResult {
    page: {
        num: number;
        size: number;
        count: number;
    };
    root: ReplyItem;
    replies: ReplyItem[] | null;
    [key: string]: any;
}
