import type { AxiosRequestConfig } from "axios";
declare class RangeDownloader {
    url: string;
    private onerror;
    private onload;
    private onprogress;
    private oncompleted;
    totalSize: number;
    downloadedSize: number;
    private abortController;
    filePath: string;
    private axiosRequestConfig?;
    status: "pending" | "running" | "paused" | "canceled" | "error" | "completed";
    private maxRetries;
    private timeout;
    private task;
    private initialized;
    constructor(param: {
        url: string;
        filePath: string;
        axiosRequestConfig?: {
            headers?: Record<string, string>;
            proxy?: AxiosRequestConfig["proxy"];
        };
        onerror?: (error: Error) => void;
        onload?: (downloader: RangeDownloader) => void;
        onprogress?: (progress: {
            loaded: number;
            total: number;
            progress: number;
        }) => void;
        oncompleted?: (downloader: RangeDownloader) => void;
        maxRetries?: number;
        timeout?: number;
    });
    start(): Promise<void>;
    private getOffset;
    private run;
    private transfer;
    private writeResponse;
    private checkResponse;
    private reportProgress;
    private abort;
    pause(): void;
    cancel(): void;
    cleanup(): Promise<void>;
}
export default RangeDownloader;
