export const repository: string;
export const channelBase: string;
export const channelUrl: string;
export function parseChannel(value: unknown): {
    schema: 1;
    version: string;
    source: string;
    desktop: {
        tag_name: string;
        draft: false;
        assets: { name: string; browser_download_url: string; digest: string; size: number }[];
    };
};
