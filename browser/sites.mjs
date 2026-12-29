import { installAcademyNextTopic } from "./math-academy/next-topic.mjs";
import { academyQuestion } from "./math-academy/question.mjs";

const sites = [
    {
        id: "math-academy",
        hosts: ["mathacademy.com", "www.mathacademy.com"],
        question: academyQuestion,
        nextTopic: installAcademyNextTopic,
    },
];

export const siteMatches = sites.flatMap(({ hosts }) =>
    hosts.map((host) => `https://${host}/*`),
);
export const allWebOrigins = ["https://*/*", "http://*/*"];

export function siteAdapter(tabUrl) {
    if (!tabUrl) return undefined;
    const url = new URL(tabUrl);
    if (url.protocol !== "https:") return undefined;
    return sites.find(({ hosts }) => hosts.includes(url.hostname));
}
