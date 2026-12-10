/**
 * Generated from apps/api/openapi.json by `node --run gen` in apps/api. Do not edit by hand.
 */

export interface paths {
    "/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Liveness
         * @description Answers 200 while the process can serve requests. It checks no dependencies.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Alive. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Health"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/readyz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Readiness
         * @description Runs every registered dependency check. Answers 503 while a check fails or the server is shutting down.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Ready for traffic. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Readiness"];
                    };
                };
                /** @description Not ready, or shutting down. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Readiness"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/meta": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Describe the API
         * @description A public, cheap endpoint the web app can use to check that it reaches the API.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description API name and version. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Meta"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get the signed-in user
         * @description Troupe's record of the signed-in user: the account and the profile. It is created from the Clerk profile on the user's first request, so the web app can call this right after sign-in.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The signed-in user. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Me"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/profile": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Change the profile
         * @description Changes the given fields of the signed-in user's profile. Every rule broken is reported at once (422 `profile_invalid`, with a code per field); a handle someone else holds is a 409 `handle_taken`.
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProfileChanges"];
                };
            };
            responses: {
                /** @description The signed-in user. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Me"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/me/social-links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Replace the profile links
         * @description Replaces every link on the profile. A link must be https and, except for `website`, on the platform's own site (422 `social_links_invalid`, with errors at `links.<index>.url`).
         */
        put: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SocialLinks"];
                };
            };
            responses: {
                /** @description The signed-in user. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Me"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/handles/{handle}/availability": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Check a handle
         * @description Whether the signed-in user could take this handle, for checking as they type. Taking it is `PATCH /api/v1/me/profile`, which checks again.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    handle: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Whether the handle is free. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["HandleAvailability"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/handles/{handle}/lookup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Look up a handle
         * @description Who holds exactly this handle, by handle and display name only, so you can invite someone you already know. Nothing matches partly, and a deleted creator's handle is a 404, like one nobody holds.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    handle: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Who holds the handle. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["HandleLookup"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/creators/{handle}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get a creator's profile
         * @description Public fields only, and only of people you may see: yourself, and anyone you share a current project with. Anyone else, a deleted creator and a handle nobody holds are the same 404, so a hidden profile never shows that it exists.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    handle: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The creator. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CreatorProfile"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/creators": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Search creators
         * @description You and the people you share a current project with, whose handle or name contains the query, with public fields only. Troupe has no open directory, so nobody else is ever found. Creators without a handle, and deleted ones, are never found either.
         */
        get: {
            parameters: {
                query: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Text in a handle or name, 2 to 50 characters (a leading @ is dropped). The exact handle comes first, then handles starting with it, then the rest. */
                    query: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of creators. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CreatorPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List your projects
         * @description The signed-in user's projects, newest first.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only projects in this state. */
                    status?: "forming" | "active" | "done" | "cancelled";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of projects. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProjectPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Create a project
         * @description Creates a forming project with the signed-in user as its owner. Send an Idempotency-Key so a retried request does not create a second project.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewProject"];
                };
            };
            responses: {
                /** @description The new project. */
                201: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Project"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get a project
         * @description Members only: to anyone else a project is a 404, as if it did not exist.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The project. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Project"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Delete a project
         * @description Owners only, and only while the project is forming (409 `project_not_forming`) with nobody else in it (409 `project_has_members`). Later projects are completed instead.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The project is gone. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Change a project
         * @description Owners only (403 `not_allowed` for members). A done project no longer changes (409 `project_done`). Every rule broken is reported at once (422 `project_invalid`).
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProjectChanges"];
                };
            };
            responses: {
                /** @description The changed project. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Project"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/permissions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What you may do in a project
         * @description The signed-in user's role and the actions it allows right now, so the web app can show only the controls that will work. The server checks every request regardless.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The role and allowed actions. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProjectPermissions"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/members": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the members */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The members. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MemberList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/members/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * You, as a member
         * @description Your membership: whether you are still joining (`role`), and the role you were picked for (`roleId`). Someone joining reads this too.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description You, as a member. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Member"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Choose whether the project page shows you
         * @description Your own choice, in the web app, off until you turn it on. Taking yourself off the page still works once the project is done; going on it does not (409 `project_done`). Owners are on the page whatever they choose.
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MemberChoice"];
                };
            };
            responses: {
                /** @description You, as a member, with your choice. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Member"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/members/{memberId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Remove a member
         * @description Owners only. The last owner cannot be removed (409 `last_owner`). What the member did stays credited to them.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    memberId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The membership has ended. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Change a member's role
         * @description Owners only. A project always keeps an owner: the last one cannot become a member (409 `last_owner`). Someone still joining becomes a member by agreeing the terms (409 `member_joining`).
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    memberId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RoleChange"];
                };
            };
            responses: {
                /** @description The member, with the new role. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Member"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/leave": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Leave a project
         * @description Ends your membership. An owner must first make someone else an owner (409 `last_owner`); a done project keeps its members (409 `project_done`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description You are no longer a member. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/transfer-ownership": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Hand the project to another member
         * @description Owners only: the member becomes an owner and you become a member, in one step. Someone still joining cannot take the project over (409 `member_joining`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["OwnershipTransfer"];
                };
            };
            responses: {
                /** @description The members after the handover. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MemberList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/members/me/referral": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your referral code
         * @description Your code in this project. It never changes while you are a member.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The code. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Referral"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/invitations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List a project's invitations */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    status?: "suggested" | "pending" | "accepted" | "declined" | "revoked" | "expired";
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Newest first. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Invite a creator
         * @description An owner's invitation is sent at once (by email, too). A member's becomes a suggestion that an owner approves. One open invitation per person; at most 20 open per project.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewInvitation"];
                };
            };
            responses: {
                /** @description The invitation, `pending` or `suggested`. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SentInvitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/invitations/{invitationId}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Send a member's suggestion
         * @description Owners only: the suggestion becomes a pending invitation and is sent.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invitation, sent. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SentInvitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/invitations/{invitationId}/revoke": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Withdraw an invitation
         * @description Owners only: an open invitation or suggestion is withdrawn; its link stops working.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invitation. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Invitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/invitations/{invitationId}/resend": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Send an invitation again
         * @description Owners only: a pending or expired invitation is sent again with a new link and expiry.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invitation, sent again. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SentInvitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/invitations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Invitations waiting for you */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Pending invitations addressed to you, newest first. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationList"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/invitations/{invitationId}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept an invitation
         * @description Joins the project as a member. An expired invitation is a 410; one already answered or withdrawn is a 409.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The answered invitation. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Invitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/invitations/{invitationId}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline an invitation
         * @description Turns it down.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The answered invitation. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Invitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/invitations/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * What an invitation link is for
         * @description For the page an invitation link opens, before sign-in: the project, who sent it and a hint of the address. The token travels in the body, never in a URL that could be logged.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InvitationToken"];
                };
            };
            responses: {
                /** @description The invitation. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationPreview"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/invitations/claim": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Claim an email invitation
         * @description Attaches the invitation to you when your verified email is the one it was sent to (403 `email_mismatch` or `email_unverified` otherwise). Then accept or decline it.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InvitationToken"];
                };
            };
            responses: {
                /** @description The invitation, now yours. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Invitation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description No longer available: it expired. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/draft": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The terms a new proposal starts from
         * @description Each member paid what their role offers, and the defaults for the rest. Change it as the team likes and send it as a new proposal; its shares need not add up yet. A counter-offer or an amendment starts from the version it builds on instead.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The starting terms. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsDraft"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List a project's terms proposals */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Newest version first. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposalPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Propose terms, or counter the open proposal
         * @description Creates the next version, which the proposer accepts at once. One proposal is open at a time: to counter it, name it in `basedOnVersion`; it is then superseded. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewTermsProposal"];
                };
            };
            responses: {
                /** @description The new version: `open`, or `accepted` in a project of one. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals/{version}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One version of the terms */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The proposal. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals/{version}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept the open proposal
         * @description Once every member has accepted, the proposal is `accepted` and becomes the agreement. Naming any version but the open one is a 409. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The proposal. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals/{version}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline the open proposal
         * @description Anyone may then propose again. The proposer withdraws instead. Naming any version but the open one is a 409. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The proposal. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals/{version}/withdraw": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Withdraw the open proposal
         * @description For the member who proposed it, or an owner. Naming any version but the open one is a 409. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The proposal. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/terms/proposals/{version}/diff": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** What changed between two versions */
        get: {
            parameters: {
                query?: {
                    /** @description The version to compare with; by default the one this version answers. */
                    against?: number;
                };
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Changed dates and notes, deliverables and split lines. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TermsDiff"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/activate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start the work
         * @description Owners only. A forming project becomes active under its current agreement: it needs one (409 `agreement_missing`) and at least two members (409 `too_few_members`). Activating an active project is a 409 `project_active`. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The active project. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Project"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/complete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Finish the project
         * @description Owners only. An active project becomes done, and read-only from then on apart from money and privacy requests; an open terms proposal is cancelled. Completing a forming project is a 409 `project_forming`. Web app only.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The done project. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Project"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/page": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get the project page
         * @description Owners only. Whether the page is open, and its link.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The page. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PitchPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/page/open": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Open the project page
         * @description Owners only, in the web app. The first opening makes the link; opening again keeps it. Each opening records a fingerprint of the pitch in the project's history. The page needs a description first (422 `page_needs_description`). Opening an open page changes nothing; a done project's page can't be opened (409 `project_done`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The open page. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PitchPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/page/close": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Close the project page
         * @description Owners only, in the web app, even once the project is done. The link stops working until the page is opened again. A page never opened is a 409 `page_not_opened`; closing a closed page changes nothing.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The closed page. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PitchPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/page/rotate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Get a new page link
         * @description Owners only, in the web app, even once the project is done. The page gets a new link at once, open or closed, and the old one stops working. A page never opened is a 409 `page_not_opened`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The page, with its new link. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PitchPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/page/visits": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Count the page's visits
         * @description Owners only, in the web app, even once the project is done: the last 90 days.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The visits. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PageVisits"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/pages/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Open a project page
         * @description For anyone with the link, signed in or not. A draft, closed or rotated page, and a link that never was one, are all the same 404 `page_not_found`. Each view counts as a visit, once an hour per visitor, unless it is by the project's own members. Answers are never indexed, cached or sent on as a referrer, and each address has its own limit.
         */
        get: {
            parameters: {
                query?: {
                    /** @description The referral code of the member who shared the link (#14), whose visits it counts. One that isn't a current member's counts as nobody's; given twice, the first counts. */
                    ref?: string | string[];
                };
                header?: never;
                path: {
                    /** @description From the page's link. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The page. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PublicPage"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/pages/{token}/pledges": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Pledge to a project
         * @description For anyone with the page's link, no sign-in needed, while its campaign is live, until an hour before the deadline (409 `campaign_not_live`, `pledges_closed`). It answers with Stripe's Checkout, where the backer saves a card and pays nothing: the card is charged only if pledges reach the goal. Once Stripe saved it, Troupe emails them their own link to see or cancel the pledge. A reward whose places are all taken is 409 `reward_gone`. Each address can pledge a few times an hour.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description From the page's link. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PledgeInput"];
                };
            };
            responses: {
                /** @description Where to send the backer. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PledgeCheckout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/pledges/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * What a pledge link is for
         * @description For the page a pledge link opens: the pledge, and whether it can still be cancelled. The token travels in the body, never in a URL that could be logged.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PledgeToken"];
                };
            };
            responses: {
                /** @description The pledge. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BackerPledge"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/pledges/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Cancel a pledge
         * @description Through the backer's own link, until the campaign's deadline (409 `pledge_locked` after). Troupe then takes the card off in Stripe, so it is never charged. Cancelling it again changes nothing.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PledgeToken"];
                };
            };
            responses: {
                /** @description The pledge, cancelled. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BackerPledge"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/public/pledges/pay": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Pay a pledge whose charge failed
         * @description Through the backer's own link, from the email Troupe sent when the charge failed, until a week after the deadline (409 `payment_window_closed`). It answers with Stripe's Checkout, where the backer pays; each new one stops the one before, so a pledge is never paid twice (409 `pledge_paid` once it is).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PledgeToken"];
                };
            };
            responses: {
                /** @description Where to send the backer. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PledgePayment"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/roles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the roles
         * @description Members, and their Claude Code, read the project’s roles, open and closed, in order.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The roles in order. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RoleList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Open a role
         * @description Owners only, in the web app. The role is open, last in the list. Every rule broken is reported at once (422 `role_invalid`). The open roles’ shares, each counted once a slot, add up to at most 10000 basis points (422 `shares_over_total`). A project has at most 50 roles (409 `too_many_roles`). Send an Idempotency-Key so a retry does not add it twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewRole"];
                };
            };
            responses: {
                /** @description The new role. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Role"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/roles/{roleId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Change a role
         * @description Owners only, in the web app, as of the version in If-Match. Every rule broken is reported at once (422 `role_invalid`). The open roles’ shares, each counted once a slot, add up to at most 10000 basis points (422 `shares_over_total`).
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                    roleId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RoleChanges"];
                };
            };
            responses: {
                /** @description The changed role. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Role"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/roles/{roleId}/close": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Close a role
         * @description Owners only, in the web app. A closed role leaves the project page and takes no applications. Closing a closed role changes nothing.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    roleId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The closed role. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Role"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/roles/{roleId}/reopen": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Reopen a role
         * @description Owners only, in the web app. The open roles’ shares, each counted once a slot, add up to at most 10000 basis points (422 `shares_over_total`). Reopening an open role changes nothing.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    roleId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The open role. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Role"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/roles/{roleId}/move": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Move a role
         * @description Owners only, in the web app. Puts the role after another of the project’s roles (422 `position_invalid` otherwise), or first.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    roleId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RoleMove"];
                };
            };
            responses: {
                /** @description The role where it now is. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Role"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/pages/{token}/uploads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start uploading a file for an application
         * @description A file goes up as a project's files do (`…/assets/uploads`), on the page's link: this, then a PUT of the file to `upload.url` with `upload.headers`, then `…/complete`. It stays yours alone until it goes in an application, and is deleted if it goes in none within 24 hours. Your files waiting to go in an application to the project hold 5 files and 50 MB in all (409 `application_files_full`). A video is shared as a link, never uploaded (422 `asset_invalid`, `video_not_allowed`). A draft, closed or rotated page, and a link that never was one, are the same 404 `page_not_found`. The project's members can't apply to it (409 `already_member`), nor anyone to a done project (409 `project_done`). In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description From the page's link. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["UploadRequest"];
                };
            };
            responses: {
                /** @description Your pending file, and where to send it. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["UploadTicket"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/pages/{token}/uploads/{assetId}/complete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Complete an upload for an application
         * @description Once the PUT succeeded: checks that storage holds the file announced, as for a project's files (409 `upload_missing`, 422 `upload_mismatch`). Only its uploader completes it; anyone else gets 404 `asset_not_found`. Completing a ready file returns it. A draft, closed or rotated page, and a link that never was one, are the same 404 `page_not_found`. The project's members can't apply to it (409 `already_member`), nor anyone to a done project (409 `project_done`). In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description From the page's link. */
                    token: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The file, ready to go in your application. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Asset"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/pages/{token}/applications": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Apply for a role
         * @description For one of the page's open roles, keeping the role's rules: its questions answered, a video link when it wants one, and that you are 18 or older for an adults-only role (422 `application_invalid`). Files are your own completed uploads on this page that aren't in an application yet. One open application per project: withdraw it to apply for another role (409 `application_exists`). Anyone applies at most 10 times a day, across projects (429 `too_many_applications`, with `Retry-After`). The owners are told. A draft, closed or rotated page, and a link that never was one, are the same 404 `page_not_found`. The project's members can't apply to it (409 `already_member`), nor anyone to a done project (409 `project_done`). In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description From the page's link. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ApplicationRequest"];
                };
            };
            responses: {
                /** @description Your application, open. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OwnApplicationDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/applications": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List your applications
         * @description Yours, to every project, newest first, whatever became of them. In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of your applications. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OwnApplicationPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/applications/{applicationId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read one of your applications
         * @description With its files. Anyone else's application is 404 `application_not_found`. In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your application. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OwnApplicationDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/applications/{applicationId}/withdraw": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Withdraw one of your applications
         * @description While it is open. One withdrawn already is returned as it is; one accepted or declined is 409 `application_closed`. The owners see it withdrawn, and you may apply to the project again, for any role. In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your application, withdrawn. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OwnApplicationDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/applications/{applicationId}/files/{fileId}/download": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get a URL to download a file you sent
         * @description As for a project's files, a URL that works for a few minutes and serves the file as an attachment. In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    applicationId: string;
                    fileId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where to download the file from. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Download"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the project's applications
         * @description Owners only, in the web app. Newest first, of one role or status, or all of them. The applicant's handle and picture show only while their application is open.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description One role's applications alone. */
                    roleId?: string;
                    /** @description One status alone. */
                    status?: "open" | "accepted" | "declined" | "withdrawn";
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of applications. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicationReviewPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications/{applicationId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read an application
         * @description Owners only, in the web app. With the files the applicant sent.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The application. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicationReviewDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications/{applicationId}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline an application
         * @description Owners only, in the web app. While it is open, with a message to the applicant if you write one (422 `decline_invalid`). One declined already is returned as it is; one accepted or withdrawn is 409 `application_closed`. The applicant is told that the project did not pick them, without which owner decided.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["DeclineRequest"];
                };
            };
            responses: {
                /** @description The application, declined. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicationReviewDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications/{applicationId}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept an application
         * @description Owners only, in the web app. While it is open, its applicant joins the project as someone joining (#94), picked for the role they applied for, and is told who accepted them. They read the project, its roles, members and terms, and see the plan and the work once terms that include them are agreed; terms open now no longer name everyone, so they are cancelled. Filling the role's last slot closes it. A closed role with a slot left still takes those who applied before it closed; with none left it is 409 `role_full`. One accepted already is returned as it is; one declined or withdrawn is 409 `application_closed`. Someone in the project already is 409 `already_member`, a full project 409 `project_full`, and an applicant who deleted their account 409 `applicant_gone`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The application, accepted. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicationReviewDetails"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications/{applicationId}/files/{fileId}/download": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get a URL to download a file an applicant sent
         * @description Owners only, in the web app. As for a project's files, a URL that works for a few minutes and serves the file as an attachment, never shown in the browser.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                    fileId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where to download the file from. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Download"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/applications/{applicationId}/notes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The notes on an application
         * @description What the project's owners, and their own Claude Code, made of the application: newest first. Owners only; the applicant never sees them. Nobody reads or writes the notes on their own application (403 `own_application`).
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of notes. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicantNotePage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Add a note on an application
         * @description Owners only, on the web or through their own Claude Code, on an application in any status. A note stays as written: add another to correct it. It reaches the owners in the activity feed, and notifies nobody. Nobody reads or writes the notes on their own application (403 `own_application`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    applicationId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewApplicantNote"];
                };
            };
            responses: {
                /** @description The new note. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ApplicantNote"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/kit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your pitch and release kit
         * @description Your own link and texts, and what your link brought in, with the template. Everyone in the project has one, those still joining it too. The ETag is the template's version.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your kit. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Kit"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/kit/template": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Replace the kit's template
         * @description Owners only, in the web app, as of the version in If-Match. Each member’s texts that they kept follow it. Every rule broken is reported at once (422 `kit_invalid`). The same template again changes nothing.
         */
        put: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["KitTemplateInput"];
                };
            };
            responses: {
                /** @description The template. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["KitTemplate"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/kit/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Rewrite your own texts
         * @description Each text given becomes your own; null or blank goes back to the template's. Also through your own Claude Code. Every rule broken is reported at once (422 `kit_invalid`).
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MemberKitChanges"];
                };
            };
            responses: {
                /** @description Your kit. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Kit"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/kit/me/release-post": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark your part posted
         * @description On release day, once your part is up: its https link (422 `release_post_invalid` otherwise), which everyone in the project sees and Troupe never opens. Posting again moves the link.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ReleasePost"];
                };
            };
            responses: {
                /** @description Your kit, posted. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Kit"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/kit/release": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Who has posted their part
         * @description Everyone in the project, and where each has posted their part on release day.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The release board. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReleaseBoard"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/review-policy": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * How deliveries are approved
         * @description Troupe's own until the owners change it. The ETag is its version.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The review policy. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewPolicy"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Change how deliveries are approved
         * @description Owners only, in the web app, as of the version in If-Match. 422 `review_policy_invalid` for approvals out of range. The same policy again changes nothing.
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ReviewPolicyChanges"];
                };
            };
            responses: {
                /** @description The review policy. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewPolicy"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the work handed in
         * @description Newest first. When `nextCursor` is not null, send it as `cursor` for more.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only these. */
                    status?: "open" | "changes_requested" | "approved" | "withdrawn";
                    /** @description Only those on this task. */
                    taskId?: string;
                    /** @description Only those this person handed in. */
                    submittedBy?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of submissions. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SubmissionPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Hand in a task's work
         * @description Only the task’s assignee, for a task that needs review, also through their own Claude Code. The task moves to the top of `in_review`, which only review moves it out of. A task with work under review already takes a new revision instead (409 `submission_exists`, with `details.submissionId`). Every rule broken is reported at once (422 `submission_invalid`). Send an Idempotency-Key so a retry does not hand it in twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewSubmission"];
                };
            };
            responses: {
                /** @description Handed in, open for review. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Submission"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read work handed in */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The submission, with every revision. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Submission"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/revisions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Hand in a new revision
         * @description Only its submitter, while it is under way, up to 50 revisions. It is open for review again, and its task moves back to the top of `in_review`. Send an Idempotency-Key so a retry does not hand it in twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewRevision"];
                };
            };
            responses: {
                /** @description The submission, with the new revision first. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Submission"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/withdraw": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Withdraw work handed in
         * @description Its submitter, or an owner, in the web app, while it is under way. A task in review goes back to the top of `in_progress`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The submission, withdrawn. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Submission"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/reviews": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read the reviews of work handed in */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Its reviews, and where its approval stands. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Review work handed in
         * @description Owners only, by hand in the web app: no agent reviews. Name the revision you reviewed; only its latest is reviewed (409 `stale_revision`, with `details.currentRevision`). `request_changes` needs a comment: it sends the work back, and its task moves to the top of `in_progress`. An approval counts for its revision alone, once per owner (409 `already_approved`). Once as many owners as the review policy asks approve it, other than its submitter, it is approved: its task moves to `done` and its part counts as delivered. A project's only owner approves their own work when the policy allows it, and the approval is flagged (403 `self_approval_off` when it does not); any other submitter is reviewed by other owners (403 `own_submission`). While the rule checks find something blocking in the revision, approving it waits for its submitter to escalate it (409 `blocking_findings`, with the codes in `details.codes`); asking for changes never waits. Send an Idempotency-Key so a retry does not review it twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewReview"];
                };
            };
            responses: {
                /** @description The review, and the submission as it is now. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewOutcome"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/deliverables": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * See what each member's part asks for, and what is delivered
         * @description Under the agreement in force. Only approved work counts: each link and file of an approved revision is one piece towards a deliverable's quantity, whoever handed it in.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Each member's progress. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Deliverables"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/findings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * See what the rule checks find in work handed in
         * @description Troupe's rules read the latest revision under the agreement in force: a deliverable the agreement doesn't have blocks approval; falling short of a deliverable's quantity, or a first hand-in after the task's or the deliverable's due date (in the project's time zone), is a warning; going past the quantity is info, and so is each link, which Troupe never opens.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Its checks. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Checks"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/escalate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Ask the owners to decide despite the checks
         * @description Its submitter only, by hand in the web app, once per revision (409 `already_escalated`), while the work is open for review and the rules find something blocking in its latest revision (409 `nothing_to_escalate`). The owners then approve it or ask for changes as usual, and the approval that approves it records the findings it overrode. Approvals already given that meet the rule approve it at once. A new revision is checked afresh.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The submission as it is now, and its checks. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["EscalationOutcome"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/review-requests": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Ask teammates' Claude Code to review work handed in
         * @description Its submitter or an owner, by hand in the web app. Every other member whose Claude Code is connected then sees the request (`list_review_requests`) while the work is open for review, and may post one review of each revision: advice, never an approval. Asking again gives the request made already.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The request made already. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewRequest"];
                    };
                };
                /** @description The request, made now. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReviewRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/submissions/{submissionId}/agent-reviews": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read teammates' Claude Code reviews of work handed in */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    submissionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The request for reviews, and the reviews. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentReviewList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/agreements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List a project's agreements
         * @description Every version, newest first. Agreements never change once made.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of agreements. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgreementPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/agreements/current": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The latest agreement
         * @description A 404 `agreement_not_found` until the members first agree on terms.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The latest version. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Agreement"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/agreements/at": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The agreement in force at a time
         * @description The latest version that had taken effect by `time`, as sales are split. A 404 `agreement_not_found` before the first took effect.
         */
        get: {
            parameters: {
                query: {
                    time: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The version in force then. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Agreement"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/agreements/{version}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One version of the agreement */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    version: number;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The agreement. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Agreement"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/activity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's activity
         * @description What happened in the project, newest first, as far as you may see it: owners also see invitations; private entries show only to the people they are for. Entries appear a moment after the change, once the event is relayed.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only this type (`terms.proposed`), or every type of a subject (`terms`). */
                    type?: string;
                    /** @description Only what this person did. */
                    actorId?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of activity. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ActivityPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's board
         * @description Tasks in rank order (ties by id), so each column reads top to bottom; filter by `status` to load one column.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description One column only. */
                    status?: "todo" | "in_progress" | "blocked" | "in_review" | "done";
                    /** @description Only tasks of this member, or `none` for unassigned ones. */
                    assigneeId?: string | "none";
                    kind?: "work" | "ops";
                    label?: string;
                    /** @description Only tasks due before this date; undated tasks are left out. */
                    dueBefore?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of tasks. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TaskPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Add a task
         * @description Any member may add tasks, on the web (403 `agent_not_allowed` for Claude Code for now). The assignee must be a member and a linked deliverable one of the current agreement (422 `task_invalid`). Send an Idempotency-Key so a retry does not add it twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewTask"];
                };
            };
            responses: {
                /** @description The new task. */
                201: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Task"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** A task */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The task. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Task"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Delete a task
         * @description Members delete the tasks they created; owners any task (403 `not_allowed`).
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The task is gone. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Change a task
         * @description Members change the tasks they created or are assigned to; owners any task (403 `not_allowed`). Every rule broken is reported at once (422 `task_invalid`).
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["TaskChanges"];
                };
            };
            responses: {
                /** @description The changed task. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Task"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/move": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Move a task
         * @description Puts a task in a column, after another task there (422 `position_invalid` otherwise) or first. Review is not moved by hand: into `in_review` is 409 `submission_required`, out of it 409 `task_in_review`, and to `done` for a task that needs review 409 `review_required`. Into `blocked` needs a reason (422 `blocked_reason_required`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["TaskMove"];
                };
            };
            responses: {
                /** @description The task where it now is. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Task"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/tasks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * My tasks
         * @description The tasks assigned to you across your projects (not the done ones), soonest due first, undated last. Open tasks unless you ask for a status.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description One project only. */
                    projectId?: string;
                    /** @description One status only; every open one if left out. */
                    status?: "todo" | "in_progress" | "blocked" | "in_review" | "done";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of your tasks. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AssignedTaskPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/lanes/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * My lane
         * @description Everything in the project that is yours to do: your open tasks, and the deliverables you agreed to with the tasks linked to each.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your lane. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Lane"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/task-proposals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's task proposals
         * @description Tasks members' own Claude Code proposed, usually from the chat, newest first. Pending ones wait for a member to accept or reject them, and come with the open tasks they may repeat.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only proposals in this state: `pending` for those to decide. */
                    status?: "pending" | "accepted" | "rejected";
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of proposals. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TaskProposalPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/task-proposals/{proposalId}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept a task proposal
         * @description Puts the proposed task on the board, with any changes sent, by the rules for adding a task (422 `task_invalid`, such as for a suggested assignee who has left), and Troupe says so in the project's channel. Any member decides, on the web: Claude Code only proposes (403 `agent_not_allowed`). A proposal is decided once (409 `task_proposal_decided`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    proposalId: string;
                };
                cookie?: never;
            };
            requestBody?: {
                content: {
                    "application/json": components["schemas"]["TaskProposalAcceptance"];
                };
            };
            responses: {
                /** @description The accepted proposal, and the task it made. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AcceptedTaskProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/task-proposals/{proposalId}/reject": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Reject a task proposal
         * @description Turns the proposed task down, with a reason if you give one. Any member decides, on the web: Claude Code only proposes (403 `agent_not_allowed`). A proposal is decided once (409 `task_proposal_decided`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    proposalId: string;
                };
                cookie?: never;
            };
            requestBody?: {
                content: {
                    "application/json": components["schemas"]["TaskProposalRejection"];
                };
            };
            responses: {
                /** @description The rejected proposal. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TaskProposal"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/notes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A task's notes
         * @description What people, and their own Claude Code, left on the task for whoever works on it next: newest first. Every member reads them.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of notes. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NotePage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Add a note to a task
         * @description Any member may, on the web or through their own Claude Code. A note stays as written: add another to correct it. It reaches the activity feed, and notifies nobody.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewNote"];
                };
            };
            responses: {
                /** @description The new note. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Note"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/briefs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's briefs
         * @description What Troupe's project agent posted in the project's channel, newest first, with the facts each was written from; quiet days' briefs too, which were not posted. Every member reads them.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of briefs. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BriefPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Ask for a brief now
         * @description Owners only. Troupe writes the brief in the background and posts it in the project's channel, usually within a minute. A project may ask 5 times a day (UTC), besides its daily brief; then 429 `brief_quota`, with `Retry-After`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The brief will be written. */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BriefRequested"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/money": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's money page
         * @description What came in from each source, what the project's costs took, what each member has earned, what was sent and what is still held, and what the next payout would pay, worked out from the ledger when read (#41). Everyone who works in the project sees the same numbers, and none names a backer or a buyer. `from` and `to` narrow what moved money: income, fees, refunds and disputes, shares of costs paid in and released, transfers sent and reversed, payouts approved and refunds taken back of them, and payouts listed by when they were proposed. What's held, owed and pledged, and the next payout, are as they stand now.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Money that moved at or after this time. */
                    from?: string;
                    /** @description Money that moved before this time. */
                    to?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The project's money, by currency. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MoneySummary"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/money.csv": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's money page as a CSV file
         * @description The money page, a row per figure: `currency,section,item,person,handle,metric,value`, amounts in units of their currency, such as `1030.00`. Any text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return has an apostrophe in front, so a spreadsheet never runs it as a formula. `from` and `to` narrow what moved money: income, fees, refunds and disputes, shares of costs paid in and released, transfers sent and reversed, payouts approved and refunds taken back of them, and payouts listed by when they were proposed. What's held, owed and pledged, and the next payout, are as they stand now.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Money that moved at or after this time. */
                    from?: string;
                    /** @description Money that moved before this time. */
                    to?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The CSV file, as an attachment. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "text/csv": string;
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/earnings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your earnings
         * @description Your own money in every project whose payouts paid you, those you left included, and in all, by currency, as each project's money page has it. Never for an agent.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your earnings. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Earnings"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/income": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's income
         * @description Every payment into the project, newest first, optionally paid in a time range, of one kind, under one revenue source, or brought by one member's link. Everyone who works in the project reads it; only owners see who paid.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description At or after. */
                    from?: string;
                    /** @description Before. */
                    to?: string;
                    kind?: "pledge" | "sale" | "settle_up";
                    sourceKey?: string;
                    refCode?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of income. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["IncomePage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/income/{incomeId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * One payment, with its ledger entries
         * @description The payment and every ledger entry for it, in the order the money moved.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    incomeId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The income and its entries. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["IncomeDetail"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/ledger": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's ledger and what it holds
         * @description The ledger's entries, newest first, optionally in a time range, with what the project holds now: the sum of all its entries, in each currency, and the refunds it still owes its backers (#99).
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description At or after. */
                    from?: string;
                    /** @description Before. */
                    to?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description What the project holds, and a page of its ledger. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["LedgerPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/reconciliations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's reconciliations
         * @description Every comparison of the ledger with Stripe, newest first: daily, and on demand.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of reconciliations. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReconciliationPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Reconcile the ledger with Stripe
         * @description Owners only. Compares Stripe's payments of the last three days with the ledger, as the daily sweep does: payments the ledger is missing are recorded, and what still differs is listed. 409 `stripe_off` when payments are off; 502 when Stripe fails.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The reconciliation. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Reconciliation"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/payout-account": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your payout account
         * @description 404 `payout_account_not_found` until you set one up.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your payout account. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PayoutAccount"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Set up your payout account
         * @description Makes your Stripe connected account in the country you live in, to be paid through. Then finish it on Stripe's pages, through an onboarding link. Asked again, it answers 200 with the account you have. 422 `country_unsupported` where Troupe can't send money; 409 `stripe_off` when payments are off; 502 when Stripe fails. Never for an agent.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CreatePayoutAccount"];
                };
            };
            responses: {
                /** @description The payout account you had already. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PayoutAccount"];
                    };
                };
                /** @description Your new payout account. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PayoutAccount"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/payout-account/onboarding-link": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A link to Stripe's onboarding
         * @description A fresh link to Stripe's pages, where you give what Stripe needs to pay you. It works once and expires within minutes: ask for a new one each time. Stripe sends you back to the app's payout settings, with `?link=expired` when the link had expired. Never stored or logged, and `Cache-Control: no-store`. 409 `payout_account_disabled` once Stripe disabled the account.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The link. */
                201: {
                    headers: {
                        "Cache-Control": "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AccountLink"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/payout-account/dashboard-link": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A link to your account's dashboard on Stripe
         * @description Signs you in to your Express dashboard on Stripe, where you see what you were paid and change your bank details. Once the account is enabled: 409 `payout_account_not_enabled` before. Never stored or logged, and `Cache-Control: no-store`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The link. */
                201: {
                    headers: {
                        "Cache-Control": "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AccountLink"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/payout-account/refresh": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Read your payout account from Stripe again
         * @description Stripe tells Troupe when your account changes. If that hasn't come through yet, for example right after onboarding, this reads it now.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your payout account, as Stripe has it. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PayoutAccount"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/campaign": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The project's campaign
         * @description Its goal, deadline and rewards, and what its pledges add up to: in all, per reward, and per member's link that brought them. Everyone who works in the project reads it, through Claude Code too; those still joining it don’t. 404 `campaign_not_found` while it has none.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The campaign. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Campaign"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        /**
         * Change the campaign's draft
         * @description Owners only, in the web app, as of the version in If-Match, until it launches (409 `campaign_live`). A reward left out is gone. Every rule broken is reported at once (422 `campaign_invalid`). The same draft again changes nothing.
         */
        put: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CampaignInput"];
                };
            };
            responses: {
                /** @description The draft. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Campaign"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        /**
         * Draft the campaign
         * @description Owners only, in the web app. A project has one campaign: 409 `campaign_exists` once it has it. Every rule broken is reported at once (422 `campaign_invalid`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CampaignInput"];
                };
            };
            responses: {
                /** @description The draft. */
                201: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Campaign"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/campaign/launch": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Launch the campaign
         * @description Owners only, in the web app, as of the version in If-Match. From then on backers can pledge, and its goal, deadline and rewards stay as they are. It takes an active project whose agreement says backing is paid through Troupe (409 `backing_not_agreed`, or `backing_source_unclear` when several sources are and the draft names none), a release date in the agreement (`release_date_missing`: backers are refunded if the project has not shipped 90 days after it), a deadline from a day to 60 days away (`deadline_too_soon`, `deadline_too_late`), and no open terms that would change the currency or that source, or drop the release date (`open_terms_conflict`). Without a Stripe key, 409 `stripe_off`.
         */
        post: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The live campaign. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Campaign"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/campaign/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Cancel the campaign
         * @description Owners only, in the web app, as of the version in If-Match, while it is live and before its deadline (409 `campaign_not_live`). Nothing is charged: every pledge is released, its card taken off in Stripe, and its backer emailed.
         */
        post: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The cancelled campaign. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Campaign"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/cancel-request": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The request to cancel the project
         * @description The open one, or else the newest, for everyone who works in the project. 404 `cancel_request_not_found` before anyone asked. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every route of the request.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The request. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CancelRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Ask to cancel the project
         * @description Owners only. Only once its campaign collected its pledges (409 `campaign_not_collected`), before anyone was paid out (409 `paid_out`), and one request at a time (409 `cancel_request_open`). The owner who asks approves it; the project is cancelled once everyone who works in it approves, and one decline ends the request. Then every backer who paid is refunded, less the fee Stripe kept, the project is read-only and its page closes. A reason too long or empty is 422 `cancel_request_invalid`. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every route of the request.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CancelRequestInput"];
                };
            };
            responses: {
                /** @description The request: `approved` already when the owner works in it alone. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CancelRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/cancel-request/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve cancelling the project
         * @description Everyone who works in the project, while the request is open (409 `cancel_request_closed`). The last approval cancels the project and its campaign at once: nothing more is charged, every backer who paid is refunded, less the fee Stripe kept, and the page closes. Approving again changes nothing. A project paid out meanwhile is 409 `paid_out`. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every route of the request.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CancelDecision"];
                };
            };
            responses: {
                /** @description The request: `approved` once yours was the last approval. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CancelRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/cancel-request/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline cancelling the project
         * @description Everyone who works in the project, while the request is open (409 `cancel_request_closed`), even after approving it: one decline ends the request. Whoever asked withdraws it instead (409 `own_request`). By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every route of the request.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CancelDecision"];
                };
            };
            responses: {
                /** @description The declined request. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CancelRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/cancel-request/withdraw": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Withdraw your request to cancel the project
         * @description Whoever asked, while it is open (409 `cancel_request_closed`); anyone else gets 403 `not_allowed`. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every route of the request.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CancelDecision"];
                };
            };
            responses: {
                /** @description The withdrawn request. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CancelRequest"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's shared costs
         * @description Newest first, for everyone who works in the project.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only costs in this state: `open` for those still to decide. */
                    status?: "open" | "approved" | "funding" | "funded" | "released" | "completed" | "declined" | "cancelled" | "refunding" | "refunded";
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of costs. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CostPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Propose what a task's work costs
         * @description Only whoever created the task (403 `not_allowed` for anyone else; 404 `task_not_found` for none), once the project is active (409 `project_forming`). It takes the currency of the agreement in force. Every owner and member has a share, zero for anyone who pays none of it, and the shares add up to the total: otherwise 422 `cost_invalid`, as for a total, deadline or buyer out of bounds. Whoever proposes it approves it; it is approved once everyone with a share approved the same version, and nobody pays before. Working alone, it is approved at once. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostInput"];
                };
            };
            responses: {
                /** @description The cost: `approved` already when you work in the project alone. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A shared cost
         * @description For everyone who works in the project, with who has paid their share. 404 `cost_not_found` for none by that id.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The cost. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CostDetail"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/counter": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Answer a cost with a counter-offer
         * @description Anyone who works in the project, while the cost is open (409 `cost_not_open`), answering the version they read. The next version changes what you send, keeps the rest, and is checked again as a whole (422 `cost_invalid`; `counter_unchanged` when it changes nothing). Every approval of the version before is gone: only yours counts. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostCounter"];
                };
            };
            responses: {
                /** @description The cost at its next version. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve a cost
         * @description Anyone who works in the project, approving the version they read, while the cost is open (409 `cost_not_open`). The last approval approves the cost, once: from then on it stays as it is. Approving again changes nothing. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostApprovalInput"];
                };
            };
            responses: {
                /** @description The cost: `approved` once yours was the last approval. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline a cost
         * @description Anyone who works in the project, declining the version they read, with why, while the cost is open (409 `cost_not_open`), even after approving it: one decline ends the cost. Whoever proposed the version counters it or cancels the cost instead (409 `own_version`). By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostDecline"];
                };
            };
            responses: {
                /** @description The declined cost. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Cancel a cost
         * @description Whoever proposed it, or an owner (403 `not_allowed` for anyone else), with why, before its money is released: a cost that ended already is 409 `cost_ended`. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostCancel"];
                };
            };
            responses: {
                /** @description The cancelled cost. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/receipt": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Show what you spent of a released cost
         * @description Only its buyer (403 `not_allowed` for anyone else), once Troupe released the money to them (409 `cost_not_released` before, and once a receipt is shown): what they spent, the receipt, from the project's files or links, unless the cost needs none, and a note. The cost is completed. Still allowed once the project is done or cancelled, as a receipt can come after. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every change to a cost.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CostReceiptInput"];
                };
            };
            responses: {
                /** @description The completed cost. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Cost"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/costs/{costId}/history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A shared cost's history
         * @description For everyone who works in the project: every change to the cost, oldest first, with who made it or the rule that did. Troupe's rules move the money; people only propose, answer, cancel before the release, and show receipts. 404 `cost_not_found` for none by that id.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    costId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The cost's history. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CostHistory"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/contributions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your shares of costs
         * @description Newest first, across your projects. Never for an agent.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only shares in this state: `requested` for those still to pay. */
                    status?: "requested" | "paid" | "refunded" | "cancelled";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of your shares. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ContributionPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/contributions/{contributionId}/checkout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Pay your share
         * @description Stripe's page where you pay your share: the one already open while it has time left, or a new one, which closes the one before. Never stored or logged, and `Cache-Control: no-store`. 404 `contribution_not_found` for a share that is not yours; 409 `contribution_paid`, `contribution_processing` while Stripe confirms what you paid, `contribution_closed` once the cost ended, `cost_deadline_passed`, `contribution_changed` when another request opened one meanwhile, or `stripe_off` when payments are off; 502 when Stripe fails. Never for an agent.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    contributionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The page. */
                200: {
                    headers: {
                        "Cache-Control": "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ContributionCheckout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/payouts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A project's payouts
         * @description Newest first, for everyone who works in the project.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of payouts. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PayoutPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Propose a payout of what the project holds
         * @description Owners only, once the project is done (409 `project_not_done`), with one payout open at a time in each currency (409 `payout_open`): 409 `nothing_to_pay_out` when the project holds nothing. Troupe proposes the first itself as the project is completed. It goes to everyone who works in the project to approve. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every answer to a payout.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PayoutProposal"];
                };
            };
            responses: {
                /** @description The proposed payout. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Payout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/payouts/{payoutId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A payout, line by line
         * @description For everyone who works in the project. 404 `payout_not_found` for none by that id.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    payoutId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The payout. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Payout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/payouts/{payoutId}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve a payout
         * @description Anyone who works in the project, approving the statement version they read, while the payout is proposed (409 `payout_not_open`). Troupe works the statement out again first: if what the project holds or owes changed, the new version goes to everyone and this is 409 `payout_statement_superseded`. The last approval approves it, and Troupe sends each member their transfer. Approving again changes nothing. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every answer to a payout.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    payoutId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PayoutApprovalInput"];
                };
            };
            responses: {
                /** @description The payout: `approved`, `paying` or `paid` once yours was the last. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Payout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/payouts/{payoutId}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline a payout
         * @description Anyone who works in the project, declining the statement version they read, with why, while the payout is proposed (409 `payout_not_open`), even after approving it: one decline ends it, and an owner proposes another once it's sorted out. By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every answer to a payout.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    payoutId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PayoutDecline"];
                };
            };
            responses: {
                /** @description The declined payout. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Payout"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/transfers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your transfers
         * @description What payouts sent you, newest first, across your projects. Never for an agent.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of your transfers. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TransferPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/ops": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * An ops task's details
         * @description The details and checklist, to members only. Only ops tasks have details and a checklist (409 `task_not_ops`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The details, with the task's version as the ETag. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TaskOps"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        /**
         * Set an ops task's details
         * @description Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others). The details are part of the task, so they are set against its version (If-Match) and make a new version of it. Every rule broken is reported at once (422 `ops_invalid`). Only ops tasks have details and a checklist (409 `task_not_ops`).
         */
        put: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["OpsDetails"];
                };
            };
            responses: {
                /** @description The details as set, with the task's new version as the ETag. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TaskOps"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/checklist": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Add a checklist item
         * @description Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others). The assignee must be a member (422 `not_a_member`). A checklist holds at most 100 items (409 `checklist_full`). Only ops tasks have details and a checklist (409 `task_not_ops`). Send an Idempotency-Key so a retry does not add it twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewChecklistItem"];
                };
            };
            responses: {
                /** @description The new item, last in the checklist. */
                201: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ChecklistItem"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Delete a checklist item
         * @description Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others). Only ops tasks have details and a checklist (409 `task_not_ops`).
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                    itemId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The item is gone. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Change a checklist item
         * @description Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others). Whoever the item is assigned to may also check it off and back. Only ops tasks have details and a checklist (409 `task_not_ops`).
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                    taskId: string;
                    itemId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ChecklistItemChanges"];
                };
            };
            responses: {
                /** @description The changed item. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ChecklistItem"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}/move": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Move a checklist item
         * @description Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others). Puts the item after another item of the same checklist (422 `position_invalid` otherwise) or first. Only ops tasks have details and a checklist (409 `task_not_ops`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                    itemId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ChecklistItemMove"];
                };
            };
            responses: {
                /** @description The item in its new place. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ChecklistItem"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/channels": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The chat channels you see
         * @description The project's channel, then your lane, then the task threads people have talked in, the most recently active first (up to 100). With `taskId`, that task's thread alone. Channels open the first time they are listed.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Only this task's thread, opened if nobody had yet (404 `task_not_found`). */
                    taskId?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The channels. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ChannelList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/channels/{channelId}/messages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A channel's messages
         * @description Newest first, deleted ones included without their words. A channel you do not see, such as someone else's lane, is 404 `channel_not_found`, like one that does not exist.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                    channelId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of messages. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MessagePage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Post a message
         * @description Any member, in a channel they see. A channel you do not see, such as someone else's lane, is 404 `channel_not_found`, like one that does not exist. A done project's chat is read-only (409 `project_done`). Send an Idempotency-Key so a retry does not post it twice.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    channelId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewMessage"];
                };
            };
            responses: {
                /** @description The message as posted. */
                201: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Message"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/channels/{channelId}/messages/{messageId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Delete a message
         * @description Its author, or an owner in the project's channel and the task threads (403 `not_allowed` for anyone else). Its words and mentions go; its place stays. Deleting it again changes nothing.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    channelId: string;
                    messageId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The message is deleted. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Edit a message
         * @description Its author only, owners included (403 `not_allowed` for anyone else), against the version they last loaded (If-Match). Its mentions follow the new words; its files and links stay. The same words change nothing. A deleted message is 409 `message_deleted`.
         */
        patch: {
            parameters: {
                query?: never;
                header: {
                    /** @description The ETag of the version you last loaded. A stale version is refused with 412. */
                    "if-match": string;
                };
                path: {
                    projectId: string;
                    channelId: string;
                    messageId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MessageText"];
                };
            };
            responses: {
                /** @description The message as it reads now. */
                200: {
                    headers: {
                        /** @description The version of the resource. Send it back in If-Match to change it. */
                        ETag: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Message"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The If-Match version is stale. */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/projects/{projectId}/channels/{channelId}/read": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark a channel read
         * @description Up to a message, or the channel's latest. You only: your Claude Code reads chat without marking it read (403 `agent_not_allowed`). A marker never moves back, so a tab left open on older messages does not unread newer ones. A channel you do not see is 404 `channel_not_found`. Done projects can still be read.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    channelId: string;
                };
                cookie?: never;
            };
            requestBody?: {
                content: {
                    "application/json": components["schemas"]["MarkRead"];
                };
            };
            responses: {
                /** @description Where you have read the channel up to. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ReadState"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/channels/read": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark the project's chat read
         * @description Every channel you see, up to its latest message. You only: your Claude Code reads chat without marking it read (403 `agent_not_allowed`). A marker never moves back, so a tab left open on older messages does not unread newer ones.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description All read. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/unread": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What is unread for you
         * @description Across the projects you are in, by project and channel, with how many messages mention you. What you typed yourself is never unread; what your own Claude Code wrote is, until you read it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your unread messages. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["UnreadSummary"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/realtime/tickets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Get a ticket to open a live stream
         * @description Single use, valid for 30 seconds. Only for the web app: your Claude Code gets 403 `agent_not_allowed`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A new ticket. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["StreamTicket"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/realtime/projects/{projectId}/stream": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Follow a project's events live
         * @description Server-sent events. `EventSource` cannot send your session token, so ask `POST /api/v1/realtime/tickets` for a ticket and put it in the URL; every connection, reconnects included, needs a new one (a used ticket is 401 `ticket_invalid`). Messages, each with JSON `data` and an `id` to resume after:
         *
         *     - `ready` (`StreamReady`) first.
         *     - Unnamed `message`s (`RealtimeEvent`): each event you may see, once and in order.
         *     - `heartbeat` (`StreamHeartbeat`) when idle.
         *     - `closed` (`StreamClosed`) when the server ends the stream; close the `EventSource`.
         *
         *     If the connection drops, open a new one with a new ticket and `lastEventId`.
         *
         *     Events of the project you may see, as in its activity feed. A project you are not in is 404 `project_not_found`; when you leave it, you get your `member.left`, then `closed` with `access_ended`.
         */
        get: {
            parameters: {
                query: {
                    /** @description From `POST /api/v1/realtime/tickets`. Used up by this request. */
                    ticket: string;
                    /** @description Resume after this event: the `id` of the last message you received. Leave it out to start from now. The `Last-Event-ID` header works too. */
                    lastEventId?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The stream, as `text/event-stream`. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "text/event-stream": string;
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/realtime/me/stream": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Follow your own events live
         * @description Server-sent events. `EventSource` cannot send your session token, so ask `POST /api/v1/realtime/tickets` for a ticket and put it in the URL; every connection, reconnects included, needs a new one (a used ticket is 401 `ticket_invalid`). Messages, each with JSON `data` and an `id` to resume after:
         *
         *     - `ready` (`StreamReady`) first.
         *     - Unnamed `message`s (`RealtimeEvent`): each event you may see, once and in order.
         *     - `heartbeat` (`StreamHeartbeat`) when idle.
         *     - `closed` (`StreamClosed`) when the server ends the stream; close the `EventSource`.
         *
         *     If the connection drops, open a new one with a new ticket and `lastEventId`.
         *
         *     Events addressed to you by name, in any project.
         */
        get: {
            parameters: {
                query: {
                    /** @description From `POST /api/v1/realtime/tickets`. Used up by this request. */
                    ticket: string;
                    /** @description Resume after this event: the `id` of the last message you received. Leave it out to start from now. The `Last-Event-ID` header works too. */
                    lastEventId?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The stream, as `text/event-stream`. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "text/event-stream": string;
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets/uploads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start uploading a file
         * @description Files go to storage directly, in three steps: this, then a PUT of the file to `upload.url` with `upload.headers` (within 15 minutes), then `…/complete`. Images up to 25 MB, PDFs and Office documents up to 100 MB, text and captions up to 10 MB, audio up to 500 MB, video and ZIP files up to 2 GB; 10 GB per project. A file Troupe does not keep, or one too large, is 422 `asset_invalid`; a full project is 409 `storage_full`. The upload counts against the project until it is completed, or for 6 hours. A server with no file storage answers 503 `storage_not_configured` here, on completing and on downloading; links still work.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["UploadRequest"];
                };
            };
            responses: {
                /** @description The pending file, and where to send it. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["UploadTicket"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets/{assetId}/complete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Complete an upload
         * @description Once the PUT succeeded: checks that storage holds the file announced (its size, type and first bytes) and makes it the project's. Before the PUT, 409 `upload_missing`. A different file is deleted (422 `upload_mismatch`, saying what differs); the upload stays pending, so send the right file and complete again. Only its uploader completes it; anyone else gets 404 `asset_not_found`. Completing a ready file returns it.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The file, now ready. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Asset"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets/links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Add a link
         * @description Any member. Anything but an http or https address is 422 `asset_invalid`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["LinkRequest"];
                };
            };
            responses: {
                /** @description The link. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Asset"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The project's files and links
         * @description Ready ones, the most recently added first. Agents may read them too.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Files or links alone. */
                    kind?: "file" | "link";
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of files and links. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AssetPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets/{assetId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A file or link
         * @description A pending upload is 404 `asset_not_found` to all but its uploader.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The file or link. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Asset"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Delete a file or link
         * @description Members delete what they added, owners anything (403 `not_allowed` otherwise). It comes off every task and message it was attached to. Download URLs already given out work until they expire.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description It is deleted. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/assets/{assetId}/download": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get a URL to download a file
         * @description A URL that works for 5 minutes and serves the file as an attachment, so browsers save it rather than show it. Agents may download too. A link is 409 `asset_is_link`; an upload not completed, 409 `upload_incomplete`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where to download the file from. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Download"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not set up on this server. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/attachments": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A task's files and links
         * @description In the order they were attached.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description What is attached to the task. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AssetList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Attach a file or link to a task
         * @description A ready file or link of the project, by whoever may change the task: its creator, its assignee, or an owner (403 `not_allowed` otherwise). Attaching it again changes nothing. A task holds up to 20 (409 `too_many_attachments`).
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description What is attached to the task now. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AssetList"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        /**
         * Take a file or link off a task
         * @description It stays in the project. One that is not attached is fine.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                    assetId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description It is not attached to the task. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/uploads/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Receive a file at a signed upload URL (local storage)
         * @description Only with the local storage driver, in development, whose signed URLs point here; with a bucket, files go to the bucket and this is 404. The URL is the credential: no sign-in. Send exactly the Content-Type and Content-Length it was signed for (403 `upload_headers_mismatch`); an expired or altered URL is 403 `url_expired` or `url_invalid`.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    token: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "*/*": string;
                };
            };
            responses: {
                /** @description The file is stored. Complete the upload next. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/downloads/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Serve a file at a signed download URL (local storage)
         * @description Only with the local storage driver, in development, whose signed URLs point here; with a bucket, files go to the bucket and this is 404. The URL is the credential: no sign-in. An expired or altered URL is 403 `url_expired` or `url_invalid`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The file, as an attachment. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/octet-stream": string;
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/notifications": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your notifications
         * @description Newest first, across your projects and invitations. Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`). Kept 90 days, read or not; a project's go with it, and when you leave it. New ones arrive on your stream as `notification.created`.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                    /** @description Only the ones not read yet. */
                    unreadOnly?: "true" | "false";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of notifications. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NotificationPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/notifications/unread-count": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * How many of your notifications are unread
         * @description Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The count. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NotificationCount"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/notifications/{notificationId}/read": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark a notification read
         * @description Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`). One read already keeps when it was first read. Someone else's is 404 `notification_not_found`, like one that does not exist.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    notificationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description It is read. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/notifications/read-all": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark your notifications read
         * @description Every unread one, or those up to the newest you have seen. Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`). A notification you do not have is 404 `notification_not_found`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: {
                content: {
                    "application/json": components["schemas"]["NotificationsRead"];
                };
            };
            responses: {
                /** @description They are read. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/notification-preferences": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What you are notified about, and how
         * @description For each type: in the app, by email, both or neither. Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Your choice for every type. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NotificationPreferences"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        /**
         * Choose what you are notified about, and how
         * @description Sets each type you send, whole; the types you leave out keep their setting. Email off stops that type's emails from the next one on. Yours only, and you only: your Claude Code cannot read or change them (403 `agent_not_allowed`).
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NotificationPreferencesChange"];
                };
            };
            responses: {
                /** @description Your choice for every type, as it is now. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NotificationPreferences"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/tokens": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Your tokens
         * @description Newest first: those that work, and those that expired lately. Revoked ones are gone. Yours only, and you only: no Claude Code can make, list or revoke tokens (403 `agent_not_allowed`).
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Every token you have. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentTokenList"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Make a token for your Claude Code
         * @description Its secret is in this response only, which is `Cache-Control: no-store`: a retry with the same `Idempotency-Key` gets 409 `idempotency_response_not_kept`, not the secret again. You can have 20 that work at a time (409 `too_many_tokens`). A name or lifetime out of bounds is 422 `token_invalid`. Yours only, and you only: no Claude Code can make, list or revoke tokens (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewAgentToken"];
                };
            };
            responses: {
                /** @description The token, with its secret this once. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["IssuedAgentToken"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/tokens/{tokenId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Revoke a token
         * @description The next call with it is refused, with 401 `agent_token_revoked`. Someone else's, or one revoked already, is 404 `token_not_found`. Yours only, and you only: no Claude Code can make, list or revoke tokens (403 `agent_not_allowed`).
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    tokenId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description It no longer works. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/agent-activity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Whose Claude Code is working on what
         * @description The project's agent sessions, last seen first, for every member to see. A session seen again while you page moves to the top.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Items per page, 1 to 100 (25 if left out). */
                    limit?: number;
                    /** @description The previous page's `nextCursor`, for the page after it. */
                    cursor?: string;
                };
                header?: never;
                path: {
                    projectId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of sessions. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentSessionPage"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/claude-code/connect": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Connect your Claude Code
         * @description Makes an agent token, as `POST /api/v1/me/tokens` does, and the command that gives it to your Claude Code. The response is `Cache-Control: no-store`: a retry with the same `Idempotency-Key` gets 409 `idempotency_response_not_kept`, not the command again. You can have 20 tokens that work at a time (409 `too_many_tokens`). No Claude Code can connect another (403 `agent_not_allowed`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: {
                content: {
                    "application/json": components["schemas"]["NewClaudeCodeConnection"];
                };
            };
            responses: {
                /** @description The command, with its new token, this once. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ClaudeCodeConnection"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Conflicts with the current state. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Breaks a domain rule. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{projectId}/tasks/{taskId}/claude-code-command": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The command that starts Claude Code on a task
         * @description For any member, with their Claude Code connected: it finds the task by its reference through Troupe, so the command holds no secret.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    projectId: string;
                    taskId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The prompt and the command. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ClaudeCodeTaskCommand"];
                    };
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not signed in, or the session is not valid. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Signed in, but not allowed to do this. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Not found, or not visible to the caller. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description An upstream service failed. */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhooks/clerk": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Receive a Clerk webhook
         * @description Clerk calls this, through Svix, when a user is created, updated or deleted. The Svix signature over the exact body is checked before the body is read. Each delivery is handled once, and changes apply in the order of Clerk's `updated_at`. Not for the web app.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Handled: applied, a repeat, or an event Troupe does not use. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The request body is too large. */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhooks/stripe": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Receive a Stripe webhook
         * @description Stripe calls this with events on Troupe's own account (#36). Stripe's signature over the exact body is checked first, with five minutes' tolerance, and live-mode events are refused: Troupe runs in Stripe test mode only. A new event is stored with the job that handles it, and the answer comes before any handling. A repeat delivery changes nothing. Not for the web app.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Stored, or stored already. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The request body is too large. */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhooks/stripe/connect": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Receive a Stripe webhook about members' accounts
         * @description Stripe calls this with events on members' connected accounts (#36), signed with the Connect endpoint's own secret. Stripe's signature over the exact body is checked first, with five minutes' tolerance, and live-mode events are refused: Troupe runs in Stripe test mode only. A new event is stored with the job that handles it, and the answer comes before any handling. A repeat delivery changes nothing. Not for the web app.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Stored, or stored already. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The request does not match the API contract. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description The request body is too large. */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/dev/mailbox": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read captured emails
         * @description The 100 newest emails, newest first, with their content. Development only: the route does not exist in production.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The newest emails. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Mailbox"];
                    };
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Delete captured emails
         * @description Deletes every stored email. Development only: the route does not exist in production.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The mailbox is empty. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Too many requests. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": components["schemas"]["Problem"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** @description RFC 9457 problem details. */
        Problem: {
            /** @example urn:troupe:problem:not_found */
            type: string;
            /** @example Not found */
            title: string;
            /** @example 404 */
            status: number;
            detail: string;
            /** @example project_not_found */
            code: string;
            requestId: string;
            errors?: components["schemas"]["FieldError"][];
            details?: {
                [key: string]: unknown;
            };
        };
        FieldError: {
            /** @example body.shares.0.bps */
            path: string;
            message: string;
            code?: string;
        };
        StreamReady: {
            /** @example project:0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21 */
            stream: string;
            /**
             * @description The number of the last event the stream handled: resume after it.
             * @example 42
             */
            position: number;
            /** @description You cannot catch up from `lastEventId` (the events were deleted, or it is not a number the stream reached): load what you show again, then follow the stream from here. */
            reset: boolean;
            /**
             * @description How often an idle stream sends `heartbeat`: if none comes, reconnect.
             * @example 25000
             */
            heartbeatMs: number;
        };
        RealtimeEvent: {
            /**
             * @description The event's number in this stream, also the message's `id`.
             * @example 43
             */
            sequence: number;
            /**
             * Format: uuid
             * @description The event's id, as in the activity feed.
             */
            id: string;
            /**
             * @description What happened, `<subject>.<verb>`: `message.posted`, `task.updated`, ...
             * @example message.posted
             */
            type: string;
            /** Format: uuid */
            projectId: string | null;
            /**
             * Format: uuid
             * @description Who did it.
             */
            actorId: string;
            /**
             * @description How: in the web app, through their own Claude Code, or Troupe for them.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /** @description The event's facts, by type: ids and the fields that changed. Never secrets. */
            payload: {
                [key: string]: unknown;
            };
            /** Format: date-time */
            occurredAt: string;
        };
        StreamHeartbeat: {
            /**
             * @description The number of the last event the stream handled: resume after it.
             * @example 42
             */
            position: number;
        };
        StreamClosed: {
            /**
             * @description The number of the last event the stream handled: resume after it.
             * @example 42
             */
            position: number;
            /**
             * @description `access_ended`: you left the project, or it was deleted; do not reconnect. `expired` (after 15 minutes) or `shutdown`: reconnect with a new ticket and `lastEventId`.
             * @enum {string}
             */
            reason: "access_ended" | "expired" | "shutdown";
        };
        Health: {
            /** @enum {string} */
            status: "ok";
        };
        Readiness: {
            /** @enum {string} */
            status: "ready" | "not_ready" | "shutting_down";
            checks: {
                /** @example database */
                name: string;
                /** @enum {string} */
                status: "ok" | "failing";
            }[];
        };
        Meta: {
            /** @example troupe-api */
            name: string;
            /** @example v1 */
            apiVersion: string;
        };
        Me: {
            /** Format: uuid */
            id: string;
            /** @example ada@example.com */
            email: string | null;
            /** @description Only a verified address can accept an email invitation. */
            emailVerified: boolean;
            /** @example Ada Lovelace */
            displayName: string;
            /**
             * @description Chosen on the profile page; other creators find and invite you by it.
             * @example ada.l
             */
            handle: string | null;
            avatarUrl: string | null;
            bio: string | null;
            /**
             * @example [
             *       "math",
             *       "short films"
             *     ]
             */
            niches: string[];
            socialLinks: components["schemas"]["SocialLink"][];
            /** @example Europe/London */
            timezone: string;
            /** Format: date-time */
            createdAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change the profile.
             * @example 1
             */
            version: number;
        };
        /** @description An https link on the platform's own site (any site for `website`), at most 500 characters. */
        SocialLink: {
            /**
             * @example instagram
             * @enum {string}
             */
            platform: "instagram" | "tiktok" | "youtube" | "x" | "twitch" | "linkedin" | "threads" | "facebook" | "pinterest" | "snapchat" | "patreon" | "substack" | "website";
            /** @example https://instagram.com/ada */
            url: string;
        };
        /** @description Fields left out stay as they are. */
        ProfileChanges: {
            /**
             * @description Up to 80 characters. Once set here, the name stops following the one in Clerk.
             * @example Ada L.
             */
            displayName?: string;
            /**
             * @description 3 to 30 letters, digits, underscores and dots, starting with a letter or digit. Stored in lowercase; a leading @ is dropped. The old handle is released.
             * @example ada.l
             */
            handle?: string;
            /** @description Up to 500 characters; null removes it. */
            bio?: string | null;
            /**
             * @description Up to 10 tags of 2 to 30 characters, stored in lowercase without repeats.
             * @example [
             *       "math",
             *       "short films"
             *     ]
             */
            niches?: string[];
            /**
             * @description An IANA time zone name. Due dates and briefs are shown in it.
             * @example Europe/London
             */
            timezone?: string;
        };
        SocialLinks: {
            /** @description Every link, in the order they show (at most 10). An empty list removes them. */
            links: components["schemas"]["SocialLink"][];
        };
        HandleAvailability: {
            /**
             * @description The handle as it would be stored.
             * @example ada.l
             */
            handle: string;
            available: boolean;
            /**
             * @description `yours` is available too: it is already your handle.
             * @enum {string}
             */
            reason: "available" | "yours" | "taken" | "invalid" | "reserved";
            /** @description What to tell the creator, if anything. */
            detail: string | null;
        };
        /** @description Who holds a handle: the handle and display name, and nothing else. */
        HandleLookup: {
            /** @example ada.l */
            handle: string;
            /** @example Ada Lovelace */
            displayName: string;
        };
        /** @description A creator as other creators see them: never the email or account details. */
        CreatorProfile: components["schemas"]["CreatorSummary"] & {
            bio: string | null;
            socialLinks: components["schemas"]["SocialLink"][];
            /** @example Europe/London */
            timezone: string;
        };
        /** @description A creator in search results: public fields only. */
        CreatorSummary: {
            /** Format: uuid */
            id: string;
            /** @example ada.l */
            handle: string;
            /** @example Ada Lovelace */
            displayName: string;
            avatarUrl: string | null;
            /**
             * @example [
             *       "math",
             *       "short films"
             *     ]
             */
            niches: string[];
        };
        CreatorPage: {
            items: components["schemas"]["CreatorSummary"][];
            nextCursor: string | null;
        };
        Project: {
            /** Format: uuid */
            id: string;
            /** @example Spring launch */
            title: string;
            /** @description Public: anyone with the project page link reads it, next to the pitch video. As much of the idea as the organizer wants to share. */
            description: string | null;
            /**
             * @description The organizer's pitch video: an https link. Troupe never stores the video.
             * @example https://www.youtube.com/watch?v=abc123
             */
            pitchVideoUrl: string | null;
            /** @description Private: the whole idea and how the team makes it, for members only. Null for someone still joining (#94), who sees it once terms that include them are agreed. */
            plan: string | null;
            /**
             * @description IANA time zone for the project's dates.
             * @example Europe/London
             */
            timezone: string;
            /**
             * @description `forming` while the creators agree on terms, `active` once an owner starts the work under an agreement, `done` once an owner completes it, and `cancelled` once a funded project that will not ship is cancelled (#99). Done and cancelled projects are read-only.
             * @enum {string}
             */
            status: "forming" | "active" | "done" | "cancelled";
            /**
             * Format: date-time
             * @description When it became active.
             */
            activatedAt: string | null;
            /**
             * Format: date-time
             * @description When it was completed.
             */
            completedAt: string | null;
            /**
             * Format: date-time
             * @description When it was cancelled (#99): a funded project that will not ship.
             */
            cancelledAt: string | null;
            /** Format: uuid */
            createdBy: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change the project.
             * @example 1
             */
            version: number;
            /**
             * @description The signed-in user's role in the project.
             * @enum {string}
             */
            role: "owner" | "member" | "joining";
        };
        /** @description The time zone defaults to the creator's own. */
        NewProject: {
            /**
             * @description Up to 120 characters, on one line.
             * @example Spring launch
             */
            title: string;
            /**
             * @description Up to 5000 characters of Markdown, public on the project page; null removes it.
             * @example A short film about engines, shot on two channels at once.
             */
            description?: string | null;
            /**
             * @description An https link of up to 2048 characters; null removes it.
             * @example https://www.youtube.com/watch?v=abc123
             */
            pitchVideoUrl?: string | null;
            /**
             * @description Up to 10000 characters, for members only; null removes it.
             * @example Week one: scripts. Week two: shoot on both channels.
             */
            plan?: string | null;
            /**
             * @description An IANA time zone name.
             * @example Europe/London
             */
            timezone?: string;
        };
        ProjectPage: {
            items: components["schemas"]["Project"][];
            nextCursor: string | null;
        };
        /** @description Fields left out stay as they are. */
        ProjectChanges: {
            /**
             * @description Up to 120 characters, on one line.
             * @example Spring launch
             */
            title?: string;
            /**
             * @description Up to 5000 characters of Markdown, public on the project page; null removes it.
             * @example A short film about engines, shot on two channels at once.
             */
            description?: string | null;
            /**
             * @description An https link of up to 2048 characters; null removes it.
             * @example https://www.youtube.com/watch?v=abc123
             */
            pitchVideoUrl?: string | null;
            /**
             * @description Up to 10000 characters, for members only; null removes it.
             * @example Week one: scripts. Week two: shoot on both channels.
             */
            plan?: string | null;
            /**
             * @description An IANA time zone name.
             * @example Europe/London
             */
            timezone?: string;
        };
        ProjectPermissions: {
            /** @enum {string} */
            role: "owner" | "member" | "joining";
            /**
             * @description Allowed on the project as a whole.
             * @example [
             *       "project.read",
             *       "invite.suggest"
             *     ]
             */
            actions: ("project.read" | "workspace.read" | "project.update" | "project.delete" | "project.activate" | "project.complete" | "project.leave" | "page.read" | "page.open" | "page.close" | "kit.manage" | "kit.edit" | "role.manage" | "application.read" | "application.note" | "application.decide" | "member.manage" | "member.show" | "member.hide" | "invite.create" | "invite.suggest" | "terms.propose" | "terms.respond" | "terms.withdraw" | "task.create" | "task.update" | "task.delete" | "task.waive_review" | "submission.create" | "submission.withdraw" | "submission.review" | "submission.request_agent_review" | "submission.agent_review" | "submission.escalate" | "review_policy.update" | "task.propose" | "note.add" | "message.post" | "message.edit" | "message.delete" | "chat.mark_read" | "asset.add" | "asset.delete" | "brief.create" | "money.read" | "money.reconcile" | "campaign.read" | "campaign.edit" | "campaign.launch" | "campaign.cancel" | "cancel_request.read" | "cancel_request.create" | "cancel_request.decide" | "cancel_request.withdraw" | "cost.read" | "cost.propose" | "cost.respond" | "cost.cancel" | "cost.receipt" | "cost.remind" | "payout.read" | "payout.propose" | "payout.respond")[];
            /**
             * @description Allowed only on items the signed-in user created or is assigned to.
             * @example []
             */
            ownActions: ("project.read" | "workspace.read" | "project.update" | "project.delete" | "project.activate" | "project.complete" | "project.leave" | "page.read" | "page.open" | "page.close" | "kit.manage" | "kit.edit" | "role.manage" | "application.read" | "application.note" | "application.decide" | "member.manage" | "member.show" | "member.hide" | "invite.create" | "invite.suggest" | "terms.propose" | "terms.respond" | "terms.withdraw" | "task.create" | "task.update" | "task.delete" | "task.waive_review" | "submission.create" | "submission.withdraw" | "submission.review" | "submission.request_agent_review" | "submission.agent_review" | "submission.escalate" | "review_policy.update" | "task.propose" | "note.add" | "message.post" | "message.edit" | "message.delete" | "chat.mark_read" | "asset.add" | "asset.delete" | "brief.create" | "money.read" | "money.reconcile" | "campaign.read" | "campaign.edit" | "campaign.launch" | "campaign.cancel" | "cancel_request.read" | "cancel_request.create" | "cancel_request.decide" | "cancel_request.withdraw" | "cost.read" | "cost.propose" | "cost.respond" | "cost.cancel" | "cost.receipt" | "cost.remind" | "payout.read" | "payout.propose" | "payout.respond")[];
        };
        /** @description Current members, earliest joined first. */
        MemberList: {
            items: components["schemas"]["Member"][];
        };
        Member: {
            /**
             * Format: uuid
             * @description The membership: use it to change or remove the member.
             */
            id: string;
            /** Format: uuid */
            userId: string;
            /**
             * @description `joining` from being accepted or invited until terms that name them are agreed (#94): until then they read the project, its roles, members and terms, and answer the terms, but not the plan or the work. Then `member`; an owner can make a member an `owner`.
             * @enum {string}
             */
            role: "owner" | "member" | "joining";
            /**
             * Format: uuid
             * @description The role they were picked for, when an owner accepted their application; null otherwise.
             */
            roleId: string | null;
            /** Format: date-time */
            joinedAt: string;
            /** @example Ada Lovelace */
            displayName: string;
            /** @example ada.l */
            handle: string | null;
            avatarUrl: string | null;
            /** @description Whether the project page shows the member, as they chose. Owners are on it whatever this says. */
            showOnPage: boolean;
            /** @description Whether a payout can pay them now: true once their payout account is enabled (#37). Null when the agreement in force pays them no money, or none is in force yet. No detail of the account is ever shown. */
            payoutReady: boolean | null;
        };
        MemberChoice: {
            /** @description Whether the project page shows you: your name and picture. */
            showOnPage: boolean;
        };
        RoleChange: {
            /**
             * @description Someone still joining becomes a member by agreeing the terms, never by this.
             * @enum {string}
             */
            role: "owner" | "member";
        };
        OwnershipTransfer: {
            /**
             * Format: uuid
             * @description The membership that becomes an owner.
             */
            memberId: string;
        };
        Referral: {
            /** @example K7QM2XRA */
            refCode: string;
            /**
             * @description Public links of the project carry the code as `?ref=<refCode>`; leads, RSVPs and sales that arrive through them are credited to this member.
             * @enum {string}
             */
            queryParameter: "ref";
        };
        SentInvitation: components["schemas"]["Invitation"] & {
            /**
             * Format: uri
             * @description The invitation's link, for an owner to pass on themselves, only while this server sends no email; otherwise null, as for an invitation by handle or a suggestion. Only the invited address can claim it. A response with a link is `Cache-Control: no-store`: a retry with the same `Idempotency-Key` is refused rather than shown it again.
             * @example https://app.troupe.example/invitations/claim#token=…
             */
            link: string | null;
        };
        /** @description The invited creator; null for an email invitation nobody has claimed. */
        Person: {
            /** Format: uuid */
            userId: string;
            displayName: string;
            handle: string | null;
            avatarUrl: string | null;
        } | null;
        Invitation: {
            /** Format: uuid */
            id: string;
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            };
            /**
             * @description `suggested` by a member until an owner approves it; `pending` once sent; then `accepted`, `declined`, `revoked` or `expired`.
             * @enum {string}
             */
            status: "suggested" | "pending" | "accepted" | "declined" | "revoked" | "expired";
            invitee: components["schemas"]["Person"];
            /**
             * @description The address an email invitation went to.
             * @example grace@example.com
             */
            inviteeEmail: string | null;
            sentBy: components["schemas"]["Person"] & unknown;
            suggestedBy: components["schemas"]["Person"] & unknown;
            /** Format: date-time */
            expiresAt: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            respondedAt: string | null;
        };
        /** @description Exactly one of a handle (an existing creator) or an email address (anyone; they claim it after signing in with that verified address). */
        NewInvitation: {
            /** @example grace */
            handle?: string;
            /** @example grace@example.com */
            email?: string;
        };
        InvitationPage: {
            items: components["schemas"]["Invitation"][];
            nextCursor: string | null;
        };
        InvitationList: {
            items: components["schemas"]["Invitation"][];
        };
        InvitationPreview: {
            projectTitle: string;
            inviterName: string;
            /**
             * @description The invited address, shortened: sign up or in with it to claim.
             * @example g…@example.com
             */
            emailHint: string;
            /** Format: date-time */
            expiresAt: string;
        };
        InvitationToken: {
            /** @description The token from the invitation link (after `#token=`). */
            token: string;
        };
        TermsDraft: {
            /**
             * Format: date
             * @example 2026-04-30
             */
            startDate: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            endDate: string | null;
            /**
             * Format: date
             * @description The day everyone posts their part.
             * @example 2026-04-30
             */
            releaseDate: string | null;
            notes: string | null;
            deliverables: components["schemas"]["Deliverable"][];
            /** @description A line for every member. Shares add up to 10,000 basis points. */
            split: components["schemas"]["SplitLine"][];
            /**
             * @description Every amount in the terms is in it.
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description Every way the project makes money. */
            sources: components["schemas"]["RevenueSource"][];
            /** @description Whether approved costs are repaid before fixed amounts and shares. */
            costsRepaidFirst: boolean;
            /**
             * Format: uuid
             * @description Whose idea the project is, should it end without shipping.
             */
            conceptOwnerId: string;
            /**
             * @description What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or nothing (`forfeit`).
             * @enum {string}
             */
            leaverRule: "keep_approved" | "forfeit";
        };
        Deliverable: {
            /** @description Stays the same across versions; send it back to keep a deliverable. */
            key: string;
            /**
             * Format: uuid
             * @description The member who delivers it.
             */
            userId: string;
            /** @example Edit the launch film */
            description: string;
            /** @example 1 */
            quantity: number;
            /**
             * Format: date
             * @example 2026-04-30
             */
            dueDate: string | null;
        };
        /** @description What the member is paid, at the end, from what the project brings in: a `share` in basis points (100 is 1%), a `fixed` amount in cents of the terms' currency, or `credit` only. */
        SplitLine: {
            /** Format: uuid */
            userId: string;
            /** @enum {string} */
            kind: "share";
            /**
             * @description Basis points: 10,000 is 100%.
             * @example 5000
             */
            bps: number;
        } | {
            /** Format: uuid */
            userId: string;
            /** @enum {string} */
            kind: "fixed";
            /** @example 50000 */
            cents: number;
        } | {
            /** Format: uuid */
            userId: string;
            /** @enum {string} */
            kind: "credit";
        };
        /** @description One way the project makes money. */
        RevenueSource: {
            /** @description Stays the same across versions; send it back to keep a source. */
            key: string;
            /** @example Pre-orders */
            label: string;
            /**
             * @description `through_troupe`: paid into Troupe and split there, such as backing, sales or tickets. `kept`: each member's own earnings on their own channel, with nothing to split. `settled_up`: lands with one member, the receiver, who pays it in to be split.
             * @enum {string}
             */
            kind: "through_troupe" | "kept" | "settled_up";
            /**
             * Format: uuid
             * @description The member a `settled_up` source lands with; null for the other kinds.
             */
            receiverId: string | null;
        };
        TermsProposalPage: {
            items: components["schemas"]["TermsProposal"][];
            nextCursor: string | null;
        };
        TermsProposal: {
            /** Format: uuid */
            id: string;
            /** @example 2 */
            version: number;
            /** @description The version this one answers or builds on. */
            parentVersion: number | null;
            /** Format: uuid */
            proposedBy: string;
            /**
             * @description `open` until every member accepts (`accepted`), a member declines (`declined`), the proposer withdraws it (`withdrawn`), a counter-offer replaces it (`superseded`), or the members change (`cancelled`).
             * @enum {string}
             */
            status: "open" | "superseded" | "accepted" | "declined" | "withdrawn" | "cancelled";
            /**
             * Format: date
             * @example 2026-04-30
             */
            startDate: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            endDate: string | null;
            /**
             * Format: date
             * @description The day everyone posts their part.
             * @example 2026-04-30
             */
            releaseDate: string | null;
            notes: string | null;
            deliverables: components["schemas"]["Deliverable"][];
            /** @description A line for every member. Shares add up to 10,000 basis points. */
            split: components["schemas"]["SplitLine"][];
            /**
             * @description Every amount in the terms is in it.
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description Every way the project makes money. */
            sources: components["schemas"]["RevenueSource"][];
            /** @description Whether approved costs are repaid before fixed amounts and shares. */
            costsRepaidFirst: boolean;
            /**
             * Format: uuid
             * @description Whose idea the project is, should it end without shipping.
             */
            conceptOwnerId: string;
            /**
             * @description What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or nothing (`forfeit`).
             * @enum {string}
             */
            leaverRule: "keep_approved" | "forfeit";
            acceptances: {
                /** Format: uuid */
                userId: string;
                /** Format: date-time */
                acceptedAt: string;
            }[];
            /** @description Members who have yet to accept an open proposal. */
            awaiting: string[];
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            closedAt: string | null;
        };
        /** @description The whole terms: a field left out takes its default, not the answered value. */
        NewTermsProposal: {
            /** @description The version this answers. Required while a proposal is open (a counter-offer names the open version); otherwise optional, to build on an earlier version. */
            basedOnVersion?: number;
            /**
             * Format: date
             * @example 2026-04-30
             */
            startDate?: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            endDate?: string | null;
            /**
             * Format: date
             * @description The day everyone posts their part; not before the start date.
             * @example 2026-04-30
             */
            releaseDate?: string | null;
            notes?: string | null;
            deliverables: {
                /** @description A deliverable of the version built on; leave out for a new one. */
                key?: string;
                /** Format: uuid */
                userId: string;
                description: string;
                /** @description Default 1. */
                quantity?: number;
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                dueDate?: string | null;
            }[];
            /** @description A line for every member: a share, a fixed amount or a credit. Shares add up to 10,000 basis points, and at least one member is paid a share. */
            split: ({
                /** Format: uuid */
                userId: string;
                /**
                 * @description The default.
                 * @enum {string}
                 */
                kind?: "share";
                /** @description 0 to 10,000. */
                bps: number;
            } | {
                /** Format: uuid */
                userId: string;
                /** @enum {string} */
                kind: "fixed";
                /** @description At least 100: one unit of the currency. */
                cents: number;
            } | {
                /** Format: uuid */
                userId: string;
                /** @enum {string} */
                kind: "credit";
            })[];
            /**
             * @description One of usd, cad, eur, gbp, aud. Default usd.
             * @example usd
             */
            currency?: string;
            /** @description At most 20. Default: one `kept` source, each member's own channels. Send the sources of the version you answer, with their keys, to keep them. */
            sources?: {
                /** @description A source of the version built on; leave out for a new one. */
                key?: string;
                label: string;
                /**
                 * @description `through_troupe`: paid into Troupe and split there, such as backing, sales or tickets. `kept`: each member's own earnings on their own channel, with nothing to split. `settled_up`: lands with one member, the receiver, who pays it in to be split.
                 * @enum {string}
                 */
                kind: "through_troupe" | "kept" | "settled_up";
                /**
                 * Format: uuid
                 * @description For a `settled_up` source, and only for one: the member it lands with.
                 */
                receiverId?: string | null;
            }[];
            /** @description Default true. */
            costsRepaidFirst?: boolean;
            /**
             * Format: uuid
             * @description A member. Default: the project's creator, if still in it, else you.
             */
            conceptOwnerId?: string;
            /**
             * @description What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or nothing (`forfeit`). Default `keep_approved`.
             * @enum {string}
             */
            leaverRule?: "keep_approved" | "forfeit";
        };
        TermsDiff: {
            fromVersion: number;
            toVersion: number;
            startDate: {
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                from: string | null;
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                to: string | null;
            } | null;
            endDate: {
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                from: string | null;
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                to: string | null;
            } | null;
            releaseDate: {
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                from: string | null;
                /**
                 * Format: date
                 * @example 2026-04-30
                 */
                to: string | null;
            } | null;
            notes: {
                from: string | null;
                to: string | null;
            } | null;
            deliverables: {
                key: string;
                /** @enum {string} */
                change: "added" | "removed" | "changed";
                from: components["schemas"]["Deliverable"] & (Record<string, never> | null);
                to: components["schemas"]["Deliverable"] & (Record<string, never> | null);
                fields: ("userId" | "description" | "quantity" | "dueDate")[];
            }[];
            /** @description Members whose pay changed; null on the side a member is missing from. */
            split: {
                /** Format: uuid */
                userId: string;
                from: components["schemas"]["MemberPay"];
                to: components["schemas"]["MemberPay"];
            }[];
            currency: {
                /** @enum {string} */
                from: "usd" | "cad" | "eur" | "gbp" | "aud";
                /** @enum {string} */
                to: "usd" | "cad" | "eur" | "gbp" | "aud";
            } | null;
            sources: {
                key: string;
                /** @enum {string} */
                change: "added" | "removed" | "changed";
                from: components["schemas"]["RevenueSource"] & (Record<string, never> | null);
                to: components["schemas"]["RevenueSource"] & (Record<string, never> | null);
                fields: ("label" | "kind" | "receiverId")[];
            }[];
            costsRepaidFirst: {
                from: boolean;
                to: boolean;
            } | null;
            conceptOwnerId: {
                /** Format: uuid */
                from: string;
                /** Format: uuid */
                to: string;
            } | null;
            leaverRule: {
                /** @enum {string} */
                from: "keep_approved" | "forfeit";
                /** @enum {string} */
                to: "keep_approved" | "forfeit";
            } | null;
        };
        /** @description What the member is paid, at the end, from what the project brings in: a `share` in basis points (100 is 1%), a `fixed` amount in cents of the terms' currency, or `credit` only. */
        MemberPay: {
            /** @enum {string} */
            kind: "share";
            bps: number;
        } | {
            /** @enum {string} */
            kind: "fixed";
            cents: number;
        } | {
            /** @enum {string} */
            kind: "credit";
        } | null;
        /** @description The project's unlisted page, as its owners see it: the pitch video and the description, for anyone with the link. The plan is never on it. */
        PitchPage: {
            /**
             * @description `draft` until an owner first opens it; then `open`, when its link works, or `closed`, when it does not.
             * @enum {string}
             */
            status: "draft" | "open" | "closed";
            /**
             * @description The link to share, on the web app: null until the page is first opened. Rotating replaces it, and the old one stops working.
             * @example https://app.troupe.example/p/Mx3d4QvQ8b2Lw1u0k9zZ7A
             */
            url: string | null;
            /**
             * Format: date-time
             * @description When it was last opened.
             */
            openedAt: string | null;
            /**
             * Format: date-time
             * @description When it was closed.
             */
            closedAt: string | null;
        };
        /** @description How many people opened the page each day, through whose link. A visitor counts once an hour; the project's own members never count. */
        PageVisits: {
            /**
             * Format: date
             * @description The first day counted.
             */
            from: string;
            /**
             * Format: date
             * @description Today, in the project's time zone.
             */
            to: string;
            /** @description Days and members with visits: the newest day first, nobody's first in a day. */
            items: components["schemas"]["PageVisitCount"][];
        };
        PageVisitCount: {
            /**
             * Format: date
             * @description The day, in the project's time zone.
             */
            day: string;
            /**
             * Format: uuid
             * @description The membership whose `?ref=` the visitors came with; null for nobody's, which counts a code no current member holds. A member who left stays in the counts they brought.
             */
            memberId: string | null;
            /** @example 12 */
            visits: number;
        };
        /** @description A project page, as anyone with its link sees it. It holds what the organizer made public and the members who chose to be on it, and nothing from inside the project. */
        PublicPage: {
            /** @example Night Market */
            title: string;
            /** @description Markdown: the part of the idea the organizer makes public. Never the plan. */
            description: string;
            /** @description The pitch video, where the organizer posted it. Troupe stores only the link. */
            pitchVideoUrl: string | null;
            /** @description The organizers, always on the page, earliest joined first. */
            owners: components["schemas"]["PagePerson"][];
            /** @description The members who chose to be on the page, earliest joined first. */
            members: components["schemas"]["PagePerson"][];
            /** @description The open roles, in the project's order. */
            roles: components["schemas"]["PageRole"][];
            campaign: components["schemas"]["PageCampaign"];
        };
        /** @description Someone on the page: a name and a picture, and no more. */
        PagePerson: {
            /** @example Ada Lovelace */
            displayName: string;
            avatarUrl: string | null;
        };
        /** @description An open role, as applicants read it. */
        PageRole: {
            /**
             * Format: uuid
             * @description The role, for applying to it (#93).
             */
            id: string;
            /** @example Editor */
            title: string;
            description: string | null;
            pay: components["schemas"]["Pay"];
            /** @description How many people the role takes. */
            slots: number;
            /** @description The slots nobody has been picked for. */
            slotsLeft: number;
            /** @description Applicants confirm they are 18 or older. */
            adultsOnly: boolean;
            inPerson: boolean;
            /** @description Where, for an in-person role. */
            location: string | null;
            /** @description What an application answers. */
            questions: string[];
            /** @description Whether applying needs a video link. */
            videoRequired: boolean;
        };
        /** @description What the role offers each person in it, paid at the end from what the project brings in: a `share` in basis points (100 is 1%), a `fixed` amount in cents, or `credit` only. An offer is not yet anyone’s pay: each member’s pay is agreed in the terms. */
        Pay: {
            /** @enum {string} */
            kind: "share";
            /** @example 1500 */
            bps: number;
        } | {
            /** @enum {string} */
            kind: "fixed";
            /** @example 50000 */
            cents: number;
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
        } | {
            /** @enum {string} */
            kind: "credit";
        };
        /** @description Its campaign once launched, with its progress, also after the deadline; null when it has none, or only a draft. */
        PageCampaign: {
            /** @enum {string} */
            status: "draft" | "live" | "collecting" | "funded" | "failed" | "cancelled";
            /**
             * @description What pledges must reach by the deadline for any card to be charged.
             * @example 500000
             */
            goalCents: number;
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description What pledges that stand add up to: active ones, and once charging began, those not given up. */
            pledgedCents: number;
            /** @description How many pledges stand. */
            backers: number;
            /** @description What charging pledges at the deadline brought in so far (#98). */
            collectedCents: number;
            /**
             * Format: date-time
             * @description When the campaign ends.
             */
            deadline: string;
            /**
             * Format: date-time
             * @description When new pledges stop: an hour before the deadline.
             */
            pledgesCloseAt: string;
            /** @description In the order the owners set. */
            rewards: components["schemas"]["PageReward"][];
        } | null;
        /** @description A reward backers can choose, as the page shows it. */
        PageReward: {
            /**
             * Format: uuid
             * @description The reward, for pledging to it.
             */
            id: string;
            /** @example Your name in the credits */
            title: string;
            description: string | null;
            /**
             * @description The least a pledge for it takes, in cents.
             * @example 2500
             */
            minimumCents: number;
            /** @description How many backers it takes at most; null for no limit. */
            limit: number | null;
            /** @description How many of those are still free; null for a reward without a limit. */
            left: number | null;
        };
        PledgeCheckout: {
            /**
             * Format: uri
             * @description Stripe's page where the backer saves a card. Send them there at once: it works for an hour, and Troupe never shows it again.
             */
            checkoutUrl: string;
        };
        PledgeInput: {
            /**
             * @description Where Troupe sends the backer their link to see or cancel the pledge. Stripe gets it too, for the backer's receipts.
             * @example backer@example.com
             */
            email: string;
            /**
             * @description What they pledge, in the campaign's currency: at least the reward's minimum.
             * @example 2500
             */
            amountCents: number;
            /**
             * Format: uuid
             * @description The reward they choose, from the page; leave it out for none.
             */
            rewardId?: string | null;
            /** @description The `ref` of the link they came with (#14), which credits a member. One that isn't a current member's counts as nobody's. */
            ref?: string | null;
        };
        /** @description A pledge, as its backer sees it through their link. Never the card: Stripe keeps it. */
        BackerPledge: {
            projectTitle: string;
            /**
             * @description `active` until the backer cancels it (`cancelled`) or the deadline. Then `released` when the campaign failed or was cancelled, never charged; otherwise `charging`, then `paid`, or `payment_failed` until the backer pays it, and `dropped` if they don’t within the week. A paid pledge is `refunded` if the campaign fell short after all.
             * @enum {string}
             */
            status: "pending" | "active" | "expired" | "cancelled" | "released" | "charging" | "paid" | "payment_failed" | "dropped" | "refunded";
            /**
             * @description Where the campaign is: see the campaign's own status.
             * @enum {string}
             */
            campaignStatus: "draft" | "live" | "collecting" | "funded" | "failed" | "cancelled";
            amountCents: number;
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description The reward they chose; null for none. */
            reward: {
                title: string;
                description: string | null;
            } | null;
            /**
             * Format: date-time
             * @description When the campaign ends: the card is charged then only if it reached its goal.
             */
            deadline: string;
            /** Format: date-time */
            activatedAt: string | null;
            /** Format: date-time */
            cancelledAt: string | null;
            /** @description Whether the backer can still cancel it. */
            cancellable: boolean;
            /** Format: date-time */
            paidAt: string | null;
            /**
             * @description Stripe's word for why the charge failed, such as `card_declined` or `authentication_required`; never anything about the card.
             * @example card_declined
             */
            chargeFailure: string | null;
            /**
             * Format: date-time
             * @description Until when the backer can pay it, after its charge failed (`POST …/pledges/pay`); null when they can’t.
             */
            payableUntil: string | null;
            /** @description What went back to the backer: what they paid, less Stripe's fee. */
            refundedCents: number | null;
            /**
             * Format: date-time
             * @description When it was released, dropped or refunded.
             */
            endedAt: string | null;
        };
        PledgeToken: {
            /** @description The token from the pledge link (after `#token=`). */
            token: string;
        };
        PledgePayment: {
            /**
             * Format: uri
             * @description Stripe's page where the backer pays the pledge. Send them there at once: it works for a day at most, and Troupe never shows it again.
             */
            checkoutUrl: string;
        };
        RoleList: {
            items: components["schemas"]["Role"][];
        };
        Role: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** @example Editor */
            title: string;
            description: string | null;
            pay: components["schemas"]["Pay"];
            /**
             * @description How many people it takes.
             * @example 1
             */
            slots: number;
            /** @description Only adults may apply. Always true for a paid or in-person role. */
            adultsOnly: boolean;
            inPerson: boolean;
            /**
             * @description Where the work is: always set for an in-person role.
             * @example London
             */
            location: string | null;
            /** @description What applicants answer, in order. */
            questions: string[];
            /** @description Whether an application needs a video link. */
            videoRequired: boolean;
            /**
             * @description `open` takes applications and shows on the project page; `closed` does not.
             * @enum {string}
             */
            status: "open" | "closed";
            /** @description Its place among the project’s roles: sort by position, then by id, comparing them as plain strings. */
            position: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change the role.
             * @example 1
             */
            version: number;
        };
        /** @description Left out: one slot, done from anywhere, open to everyone unless it pays, no questions, and a video asked for. */
        NewRole: {
            /**
             * @description Up to 80 characters, on one line.
             * @example Editor
             */
            title: string;
            /**
             * @description Up to 2000 characters; null removes it.
             * @example Cuts the launch film: ninety seconds, vertical.
             */
            description?: string | null;
            pay: components["schemas"]["PayInput"];
            /**
             * @description 1 to 20.
             * @example 1
             */
            slots?: number;
            /** @description A paid or in-person role is for adults only whatever is sent: false there is a 422 `adults_only_required`. */
            adultsOnly?: boolean;
            /** @description An in-person role needs a location. */
            inPerson?: boolean;
            /**
             * @description Up to 120 characters, on one line; null removes it.
             * @example London
             */
            location?: string | null;
            /**
             * @description Up to 5, of up to 300 characters each.
             * @example [
             *       "What have you edited that you are proud of?"
             *     ]
             */
            questions?: string[];
            /** @description Whether an application needs a video link. */
            videoRequired?: boolean;
        };
        /** @description What the role offers each person in it, paid at the end from what the project brings in: a `share` in basis points (100 is 1%), a `fixed` amount in cents, or `credit` only. An offer is not yet anyone’s pay: each member’s pay is agreed in the terms. */
        PayInput: {
            /** @enum {string} */
            kind: "share";
            /**
             * @description 1 to 10000, for each person in the role.
             * @example 1500
             */
            bps: number;
        } | {
            /** @enum {string} */
            kind: "fixed";
            /**
             * @description Above nothing.
             * @example 50000
             */
            cents: number;
            /**
             * @description One of usd, cad, eur, gbp, aud.
             * @example usd
             */
            currency: string;
        } | {
            /** @enum {string} */
            kind: "credit";
        };
        /** @description Fields left out stay as they are. */
        RoleChanges: {
            /**
             * @description Up to 80 characters, on one line.
             * @example Editor
             */
            title?: string;
            /**
             * @description Up to 2000 characters; null removes it.
             * @example Cuts the launch film: ninety seconds, vertical.
             */
            description?: string | null;
            pay?: components["schemas"]["PayInput"];
            /**
             * @description 1 to 20.
             * @example 1
             */
            slots?: number;
            /** @description A paid or in-person role is for adults only whatever is sent: false there is a 422 `adults_only_required`. */
            adultsOnly?: boolean;
            /** @description An in-person role needs a location. */
            inPerson?: boolean;
            /**
             * @description Up to 120 characters, on one line; null removes it.
             * @example London
             */
            location?: string | null;
            /**
             * @description Up to 5, of up to 300 characters each.
             * @example [
             *       "What have you edited that you are proud of?"
             *     ]
             */
            questions?: string[];
            /** @description Whether an application needs a video link. */
            videoRequired?: boolean;
        };
        RoleMove: {
            /**
             * Format: uuid
             * @description The role it goes after; null puts it first.
             */
            afterId: string | null;
        };
        UploadTicket: {
            asset: components["schemas"]["Asset"];
            upload: components["schemas"]["SignedUpload"];
        };
        Asset: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description `file`: uploaded to Troupe. `link`: an address on the web.
             * @example file
             * @enum {string}
             */
            kind: "file" | "link";
            /**
             * @description `ready`: the project's. `pending`: an upload not completed yet, which only its uploader sees.
             * @example ready
             * @enum {string}
             */
            status: "pending" | "ready";
            /** @example Cover art.png */
            title: string;
            /** @description For a file; null for a link. */
            file: {
                /**
                 * @description The name it downloads under, with its extension.
                 * @example Cover art.png
                 */
                name: string;
                /**
                 * @example image/png
                 * @enum {string}
                 */
                mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" | "application/vnd.openxmlformats-officedocument.presentationml.presentation" | "text/plain" | "text/markdown" | "text/csv" | "text/vtt" | "application/x-subrip" | "audio/mpeg" | "audio/wav" | "audio/mp4" | "video/mp4" | "video/quicktime" | "video/webm" | "application/zip";
                /**
                 * @description In bytes.
                 * @example 482133
                 */
                size: number;
            } | null;
            /**
             * @description A link's address; null for a file, which `…/download` gives a URL for. Show it as an untrusted link.
             * @example https://www.figma.com/file/abc
             */
            url: string | null;
            /** Format: uuid */
            addedBy: string;
            /**
             * @description `web` in the app, `claude_code` by the member's own Claude Code.
             * @enum {string}
             */
            via: "web" | "claude_code";
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When the project got it; null while an upload is pending.
             */
            addedAt: string | null;
            /**
             * Format: date-time
             * @description A pending upload not completed by then goes; null once ready.
             */
            expiresAt: string | null;
        };
        SignedUpload: {
            /** @enum {string} */
            method: "PUT";
            /** @description Send the file here with one PUT, the file itself as the body, before `expiresAt`. */
            url: string;
            /**
             * @description Send these headers exactly as they are: the URL is signed for them.
             * @example {
             *       "Content-Type": "image/png"
             *     }
             */
            headers: {
                [key: string]: string;
            };
            /** Format: date-time */
            expiresAt: string;
        };
        UploadRequest: {
            /**
             * @description The file's name (`File.name`): it keeps its extension, which must fit its type, and loses any folders.
             * @example Cover art.png
             */
            filename: string;
            /**
             * @description The file's type (`File.type`). Left out, empty or `application/octet-stream`, it comes from the extension.
             * @example image/png
             */
            contentType?: string;
            /**
             * @description In bytes (`File.size`).
             * @example 482133
             */
            size: number;
            /** @description Up to 200 characters; the file's name if left out. */
            title?: string | null;
        };
        /** @description An application of yours. It says nothing of who brought you, or of which owner decided. With its files. */
        OwnApplicationDetails: {
            /** Format: uuid */
            id: string;
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            };
            role: {
                /** Format: uuid */
                id: string;
                /**
                 * @description The role's title now.
                 * @example Editor
                 */
                title: string;
            };
            /**
             * @description `open` until the owners decide or the applicant withdraws it; then `accepted`, `declined` or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "accepted" | "declined" | "withdrawn";
            /** @description The applicant's video, where they posted it: why they're interested, and what they could do. Troupe stores only the link and never opens it. Show it as an untrusted link. */
            videoUrl: string | null;
            /** @description One answer to each of the role's questions, in their order then. Untrusted text, shown as written. */
            answers: string[];
            /** @description https links to their work. Show them as untrusted links. */
            sampleLinks: string[];
            /**
             * Format: date-time
             * @description When they confirmed they are 18 or older; null if they did not.
             */
            adultConfirmedAt: string | null;
            /** @description What the owners wrote to the applicant when they declined it, if anything. */
            declineMessage: string | null;
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it stopped being open.
             */
            decidedAt: string | null;
            files: components["schemas"]["ApplicationFile"][];
        };
        /** @description A file sent with an application. Its `…/files/{fileId}/download` gives a URL. */
        ApplicationFile: {
            /** Format: uuid */
            id: string;
            /** @example Showreel.pdf */
            name: string;
            /**
             * @example application/pdf
             * @enum {string}
             */
            mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" | "application/vnd.openxmlformats-officedocument.presentationml.presentation" | "text/plain" | "text/markdown" | "text/csv" | "text/vtt" | "application/x-subrip" | "audio/mpeg" | "audio/wav" | "audio/mp4" | "video/mp4" | "video/quicktime" | "video/webm" | "application/zip";
            /**
             * @description In bytes.
             * @example 482133
             */
            size: number;
        };
        ApplicationRequest: {
            /** @description One of the page's open roles; any other is 404 `role_not_found`. */
            roleId: string;
            /**
             * @description An https link to your video, up to 2048 characters: why you're interested, and what you could do. Needed when the role's `videoRequired`.
             * @example https://www.youtube.com/watch?v=hello
             */
            videoUrl?: string | null;
            /** @description One answer to each of the role's questions, in their order, each up to 2000 characters. */
            answers?: string[];
            /** @description Up to 5 https links to your work, each up to 2048 characters. */
            sampleLinks?: string[];
            /** @description Up to 5 files you uploaded on this page and completed. */
            assetIds?: string[];
            /** @description That you are 18 or older: needed for a role that's `adultsOnly`. */
            adultConfirmed?: boolean;
            /** @description The `ref` of the link that brought you. One that isn't a current member's is dropped, and the application still goes in. */
            ref?: string | null;
        };
        OwnApplicationPage: {
            items: components["schemas"]["OwnApplication"][];
            nextCursor: string | null;
        };
        /** @description An application of yours. It says nothing of who brought you, or of which owner decided. */
        OwnApplication: {
            /** Format: uuid */
            id: string;
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            };
            role: {
                /** Format: uuid */
                id: string;
                /**
                 * @description The role's title now.
                 * @example Editor
                 */
                title: string;
            };
            /**
             * @description `open` until the owners decide or the applicant withdraws it; then `accepted`, `declined` or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "accepted" | "declined" | "withdrawn";
            /** @description The applicant's video, where they posted it: why they're interested, and what they could do. Troupe stores only the link and never opens it. Show it as an untrusted link. */
            videoUrl: string | null;
            /** @description One answer to each of the role's questions, in their order then. Untrusted text, shown as written. */
            answers: string[];
            /** @description https links to their work. Show them as untrusted links. */
            sampleLinks: string[];
            /**
             * Format: date-time
             * @description When they confirmed they are 18 or older; null if they did not.
             */
            adultConfirmedAt: string | null;
            /** @description What the owners wrote to the applicant when they declined it, if anything. */
            declineMessage: string | null;
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it stopped being open.
             */
            decidedAt: string | null;
        };
        Download: {
            /** @description Open it (navigate to it) before `expiresAt`: it serves the file as an attachment, under its name. */
            url: string;
            /** Format: date-time */
            expiresAt: string;
        };
        ApplicationReviewPage: {
            items: components["schemas"]["ApplicationReview"][];
            nextCursor: string | null;
        };
        /** @description One of the project's applications. */
        ApplicationReview: {
            /** Format: uuid */
            id: string;
            role: {
                /** Format: uuid */
                id: string;
                /**
                 * @description The role's title now.
                 * @example Editor
                 */
                title: string;
            };
            applicant: components["schemas"]["Applicant"];
            referrer: components["schemas"]["Referrer"];
            /**
             * @description `open` until the owners decide or the applicant withdraws it; then `accepted`, `declined` or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "accepted" | "declined" | "withdrawn";
            /** @description The applicant's video, where they posted it: why they're interested, and what they could do. Troupe stores only the link and never opens it. Show it as an untrusted link. */
            videoUrl: string | null;
            /** @description One answer to each of the role's questions, in their order then. Untrusted text, shown as written. */
            answers: string[];
            /** @description https links to their work. Show them as untrusted links. */
            sampleLinks: string[];
            /**
             * Format: date-time
             * @description When they confirmed they are 18 or older; null if they did not.
             */
            adultConfirmedAt: string | null;
            /** @description What the owners wrote to the applicant when they declined it, if anything. */
            declineMessage: string | null;
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it stopped being open.
             */
            decidedAt: string | null;
            /**
             * Format: uuid
             * @description Who closed it: an owner, or the applicant withdrawing it.
             */
            decidedBy: string | null;
            /** @description How many files the applicant sent. */
            fileCount: number;
        };
        /** @description Who applied: their name always, more while it is open. */
        Applicant: {
            /** Format: uuid */
            userId: string;
            /** @example Grace Hopper */
            displayName: string;
            /** @description While the application is open, and they have one: their profile, which owners may open until the application closes. */
            handle: string | null;
            /** @description Only while the application is open. */
            avatarUrl: string | null;
        };
        /** @description The member whose link brought the applicant, while they are still in the project. */
        Referrer: {
            /** Format: uuid */
            membershipId: string;
            /** Format: uuid */
            userId: string;
            displayName: string;
        } | null;
        /** @description One of the project's applications, with the files the applicant sent. */
        ApplicationReviewDetails: {
            /** Format: uuid */
            id: string;
            role: {
                /** Format: uuid */
                id: string;
                /**
                 * @description The role's title now.
                 * @example Editor
                 */
                title: string;
            };
            applicant: components["schemas"]["Applicant"];
            referrer: components["schemas"]["Referrer"];
            /**
             * @description `open` until the owners decide or the applicant withdraws it; then `accepted`, `declined` or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "accepted" | "declined" | "withdrawn";
            /** @description The applicant's video, where they posted it: why they're interested, and what they could do. Troupe stores only the link and never opens it. Show it as an untrusted link. */
            videoUrl: string | null;
            /** @description One answer to each of the role's questions, in their order then. Untrusted text, shown as written. */
            answers: string[];
            /** @description https links to their work. Show them as untrusted links. */
            sampleLinks: string[];
            /**
             * Format: date-time
             * @description When they confirmed they are 18 or older; null if they did not.
             */
            adultConfirmedAt: string | null;
            /** @description What the owners wrote to the applicant when they declined it, if anything. */
            declineMessage: string | null;
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it stopped being open.
             */
            decidedAt: string | null;
            /**
             * Format: uuid
             * @description Who closed it: an owner, or the applicant withdrawing it.
             */
            decidedBy: string | null;
            /** @description How many files the applicant sent. */
            fileCount: number;
            files: components["schemas"]["ApplicationFile"][];
        };
        DeclineRequest: {
            /** @description Up to 1000 characters for the applicant, who reads it with their application. It is never emailed. */
            message?: string | null;
        };
        ApplicantNotePage: {
            items: components["schemas"]["ApplicantNote"][];
            nextCursor: string | null;
        };
        /** @description An owner's note on an application. Its applicant never sees it. */
        ApplicantNote: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            applicationId: string;
            author: components["schemas"]["Person"] & unknown;
            /**
             * @description Markdown. Render it as untrusted text.
             * @example Quick to reply. Ask about night shoots.
             */
            body: string;
            /**
             * @description How it was written: `web` in the app, `claude_code` by the author's own Claude Code.
             * @enum {string}
             */
            via: "web" | "claude_code";
            /** Format: date-time */
            createdAt: string;
        };
        NewApplicantNote: {
            /**
             * @description Markdown, up to 4000 characters; not blank.
             * @example Quick to reply. Ask about night shoots.
             */
            body: string;
        };
        /** @description The caller's own pitch and release kit (#52), with the project's template. Troupe never posts, sends a DM, or opens the links members give it: members post their part themselves. */
        Kit: {
            template: components["schemas"]["KitTemplate"];
            kit: components["schemas"]["MemberKit"];
            /** @description What the member’s link brought in so far. */
            counts: {
                /** @description Visits to the page through the member’s link, from outside the project. */
                visits: number;
                /** @description Applications made through the member’s link, whatever became of them. */
                applications: number;
                /** @description Active pledges to the project’s campaign that came through the link (#97). */
                backers: number;
            };
            /**
             * Format: date
             * @description The day everyone posts their part, from the agreement in force; null without.
             * @example 2026-04-30
             */
            releaseDate: string | null;
        };
        /** @description The project's kit template (#52), which its owners write: every member's texts start from it. */
        KitTemplate: {
            /**
             * @description The one word people comment or send to get the DM; null for none.
             * @example NIGHT
             */
            autoDmKeyword: string | null;
            /** @description The DM text. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            dmText: string;
            /** @description The pitch post's caption. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            pitchCaption: string;
            /** @description The release post's caption. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            releaseCaption: string;
            /**
             * Format: uuid
             * @description The user who last changed it; null while it is still Troupe's own.
             */
            updatedBy: string | null;
            /** Format: date-time */
            updatedAt: string | null;
            /**
             * @description Troupe's own template is version 1. Also sent as the ETag of the kit: send it back in If-Match to replace the template.
             * @example 2
             */
            version: number;
        };
        /** @description One member’s own kit: their link and their texts. */
        MemberKit: {
            /** Format: uuid */
            membershipId: string;
            /** @description The member’s referral code. */
            refCode: string;
            /**
             * Format: uri
             * @description The member’s own link to the page; null until the page first opens.
             */
            link: string | null;
            /**
             * @description Whether the page the link opens is a draft, open, or closed.
             * @enum {string}
             */
            pageStatus: "draft" | "open" | "closed";
            autoDmKeyword: string | null;
            texts: {
                dmText: components["schemas"]["KitText"];
                pitchCaption: components["schemas"]["KitText"];
                releaseCaption: components["schemas"]["KitText"];
            };
            /**
             * Format: uri
             * @description Where the member posted their part on release day: an https link that Troupe never opens. Show it as a link that opens outside the app.
             */
            releasePostUrl: string | null;
            /** Format: date-time */
            releasePostedAt: string | null;
            /**
             * @description How the member last changed their kit: `web` in the app, `claude_code` by their own Claude Code; null while they never have.
             * @enum {string|null}
             */
            via: "web" | "claude_code" | null;
            /** Format: date-time */
            updatedAt: string | null;
        };
        KitText: {
            /** @description Ready to post, with the member’s link in it. Until the page first opens, `{link}` stays as written. Render it as untrusted text. */
            text: string;
            /** @description As written, with `{link}` where the link goes: what to edit and send back. */
            written: string;
            /** @description Whether the member wrote it, or it is the template's and follows it. */
            own: boolean;
        };
        KitTemplateInput: {
            /**
             * @description One word of letters and digits, up to 30; null or blank for none.
             * @example NIGHT
             */
            autoDmKeyword: string | null;
            /** @description Up to 2200 characters; null or blank for Troupe's own. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            dmText: string | null;
            /** @description Up to 2200 characters; null or blank for Troupe's own. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            pitchCaption: string | null;
            /** @description Up to 2200 characters; null or blank for Troupe's own. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            releaseCaption: string | null;
        };
        /** @description Only the texts given change. */
        MemberKitChanges: {
            /** @description The member's own, up to 2200 characters; null or blank to go back to the template's. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            dmText?: string | null;
            /** @description The member's own, up to 2200 characters; null or blank to go back to the template's. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            pitchCaption?: string | null;
            /** @description The member's own, up to 2200 characters; null or blank to go back to the template's. `{link}` marks where the member’s own link goes: the page’s link with their referral code. */
            releaseCaption?: string | null;
        };
        ReleasePost: {
            /**
             * @description The https link to the member’s post, up to 2048 characters.
             * @example https://www.youtube.com/watch?v=nightmarket
             */
            url: string;
        };
        /** @description Who in the project has posted their part on release day, earliest joined first. */
        ReleaseBoard: {
            /**
             * Format: date
             * @description The day everyone posts their part, from the agreement in force; null without.
             * @example 2026-04-30
             */
            releaseDate: string | null;
            members: {
                /** Format: uuid */
                membershipId: string;
                person: components["schemas"]["Person"];
                /**
                 * Format: uri
                 * @description Where they posted their part: an https link that Troupe never opens. Show it as a link that opens outside the app.
                 */
                releasePostUrl: string | null;
                /** Format: date-time */
                releasePostedAt: string | null;
            }[];
        };
        /** @description How the project's deliveries are approved (#34). */
        ReviewPolicy: {
            /**
             * @description How many owners approve a delivery, besides whoever handed it in: at least 1, and no more than the project's owners.
             * @example 1
             */
            requiredOwnerApprovals: number;
            /**
             * @description Whether a project's only owner may approve the work they handed in themselves. Their approval then shows as their own.
             * @example true
             */
            allowSoleOwnerSelfApproval: boolean;
            /**
             * Format: uuid
             * @description Who changed it last; null for Troupe's.
             */
            updatedBy: string | null;
            /** Format: date-time */
            updatedAt: string | null;
            /**
             * @description Troupe's own policy is version 1. Also sent as the ETag: send it back in If-Match to change it.
             * @example 1
             */
            version: number;
        };
        /** @description Each field left out stays as it is. */
        ReviewPolicyChanges: {
            /** @description 1 to 10, and no more than the project's owners. */
            requiredOwnerApprovals?: number;
            allowSoleOwnerSelfApproval?: boolean;
        };
        /** @description A member's work, handed in for review, with every revision. */
        Submission: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            task: components["schemas"]["SubmittedTask"];
            /**
             * @description The agreed deliverable it counts for, as of its latest revision; null when its task works towards none.
             * @example trailer
             */
            deliverableKey: string | null;
            submittedBy: components["schemas"]["Person"] & unknown;
            /**
             * @description `open`: waiting for review. `changes_requested`: owners asked for changes, which a new revision answers. `approved`, or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "changes_requested" | "approved" | "withdrawn";
            /**
             * @description Its latest revision.
             * @example 1
             */
            currentRevision: number;
            /**
             * @description Why it was withdrawn; null unless it was. `withdrawn` by its submitter or an owner; by Troupe when its task went to someone else (`reassigned`), no longer needed review (`review_waived`), or its submitter left the project (`submitter_left`).
             * @enum {string|null}
             */
            withdrawnReason: "withdrawn" | "reassigned" | "review_waived" | "submitter_left" | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            version: number;
            /** @description Every revision, the latest first. */
            revisions: components["schemas"]["Revision"][];
        };
        /** @description The task it was handed in on, as it is now. */
        SubmittedTask: {
            /** Format: uuid */
            id: string;
            /** @example T-12 */
            ref: string;
            title: string;
            /** @enum {string} */
            status: "todo" | "in_progress" | "blocked" | "in_review" | "done";
        };
        /** @description One handing-in of the work, kept as it was. */
        Revision: {
            /** @example 1 */
            number: number;
            /**
             * @description Markdown, or null. Render it as untrusted text.
             * @example The cut for the trailer, 1:12, with captions burnt in.
             */
            note: string | null;
            /**
             * @description https links to the work, in the order handed in. Troupe never opens them: show them as untrusted links.
             * @example [
             *       "https://youtu.be/nightmarket"
             *     ]
             */
            links: string[];
            /** @description The project's files handed in with it, in order; one deleted since is left out. `…/assets/{assetId}/download` gives a URL for each. */
            files: components["schemas"]["Asset"][];
            /**
             * @description `web` in the app, `claude_code` by the submitter's own Claude Code.
             * @enum {string}
             */
            via: "web" | "claude_code";
            /** Format: date-time */
            submittedAt: string;
        };
        /** @description At least one link or file. */
        NewSubmission: {
            /** Format: uuid */
            taskId: string;
            /**
             * @description Markdown, up to 4000 characters: what it is, and what reviewers should know.
             * @example The cut for the trailer, 1:12, with captions burnt in.
             */
            note?: string | null;
            /**
             * @description Up to 20 https links to the work, such as its post or an unlisted video. A video is handed in as a link, never as a file.
             * @example [
             *       "https://youtu.be/nightmarket"
             *     ]
             */
            links?: string[];
            /** @description Up to 20 of the project's files, uploaded and completed (`…/assets/uploads`). No videos. */
            assetIds?: string[];
        };
        SubmissionPage: {
            items: components["schemas"]["SubmissionSummary"][];
            nextCursor: string | null;
        };
        /** @description A member's work, handed in for review. */
        SubmissionSummary: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            task: components["schemas"]["SubmittedTask"];
            /**
             * @description The agreed deliverable it counts for, as of its latest revision; null when its task works towards none.
             * @example trailer
             */
            deliverableKey: string | null;
            submittedBy: components["schemas"]["Person"] & unknown;
            /**
             * @description `open`: waiting for review. `changes_requested`: owners asked for changes, which a new revision answers. `approved`, or `withdrawn`.
             * @enum {string}
             */
            status: "open" | "changes_requested" | "approved" | "withdrawn";
            /**
             * @description Its latest revision.
             * @example 1
             */
            currentRevision: number;
            /**
             * @description Why it was withdrawn; null unless it was. `withdrawn` by its submitter or an owner; by Troupe when its task went to someone else (`reassigned`), no longer needed review (`review_waived`), or its submitter left the project (`submitter_left`).
             * @enum {string|null}
             */
            withdrawnReason: "withdrawn" | "reassigned" | "review_waived" | "submitter_left" | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            version: number;
        };
        /** @description At least one link or file. */
        NewRevision: {
            /**
             * @description Markdown, up to 4000 characters: what it is, and what reviewers should know.
             * @example The cut for the trailer, 1:12, with captions burnt in.
             */
            note?: string | null;
            /**
             * @description Up to 20 https links to the work, such as its post or an unlisted video. A video is handed in as a link, never as a file.
             * @example [
             *       "https://youtu.be/nightmarket"
             *     ]
             */
            links?: string[];
            /** @description Up to 20 of the project's files, uploaded and completed (`…/assets/uploads`). No videos. */
            assetIds?: string[];
        };
        /** @description The review, and what it did. */
        ReviewOutcome: {
            review: components["schemas"]["Review"];
            submission: components["schemas"]["SubmissionSummary"] & unknown;
            approval: components["schemas"]["Approval"];
        };
        /** @description An owner's review of one revision, kept as it was given. */
        Review: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            submissionId: string;
            /**
             * @description The revision it is about.
             * @example 1
             */
            revision: number;
            reviewer: components["schemas"]["Person"] & unknown;
            /**
             * @description `approve` the revision, or `request_changes`, which sends the work back for a new revision.
             * @enum {string}
             */
            decision: "approve" | "request_changes";
            /**
             * @description Markdown, or null. Asking for changes always says which.
             * @example Tighten the first 5 seconds, and add the captions.
             */
            comment: string | null;
            /** @description Its submitter's own approval, as the project's only owner, which the review policy allowed. */
            selfApproval: boolean;
            /** Format: date-time */
            createdAt: string;
        };
        /** @description Where its approval stands while it is open for review; null otherwise. */
        Approval: {
            /** @description Its latest revision, which approvals are for. */
            revision: number;
            /**
             * @description How many approvals approve it: as many as the review policy asks, of the owners other than its submitter, or all of them when there are fewer.
             * @example 1
             */
            required: number;
            /** @description Whether its submitter approves it themselves, as the project's only owner, which the review policy allows. */
            selfApproval: boolean;
            /** @description Whose approvals of the latest revision count, in the order given. */
            approvedBy: components["schemas"]["Person"][];
            /** @description The owners whose approval would count and who have not given it. Empty, with nothing approved, when nobody can approve it: its submitter is the project's only owner and the review policy doesn't let them. */
            waitingOn: components["schemas"]["Person"][];
        } | null;
        NewReview: {
            /**
             * @description The revision you reviewed: its latest, or the review is refused.
             * @example 1
             */
            revision: number;
            /** @enum {string} */
            decision: "approve" | "request_changes";
            /**
             * @description Markdown, up to 4000 characters. Asking for changes needs one, saying what to change.
             * @example Tighten the first 5 seconds, and add the captions.
             */
            comment?: string | null;
        };
        ReviewList: {
            /** @description Every revision's, the latest first. */
            items: components["schemas"]["Review"][];
            approval: components["schemas"]["Approval"];
        };
        Deliverables: {
            /** @description The agreement in force; null before any. */
            agreement: {
                /** Format: uuid */
                id: string;
                version: number;
            } | null;
            /** @description Each member the agreement asks for a deliverable, in the agreement's order. */
            members: components["schemas"]["MemberProgress"][];
        };
        /** @description A member's agreed deliverables, and how far each is. */
        MemberProgress: {
            /** Format: uuid */
            userId: string;
            member: components["schemas"]["Person"];
            /** @description Whether each of their deliverables is. */
            complete: boolean;
            /** @description Theirs, in the agreement's order. */
            deliverables: components["schemas"]["DeliverableProgress"][];
        };
        DeliverableProgress: {
            deliverable: components["schemas"]["Deliverable"];
            /**
             * @description The pieces approved towards its quantity, whoever handed them in.
             * @example 1
             */
            delivered: number;
            /** @description Whether as many pieces were approved as it asks for. */
            complete: boolean;
            /** @description The approved work that counts towards it, oldest first. */
            approved: components["schemas"]["ApprovedWork"][];
        };
        /** @description Approved work that counts towards a deliverable. */
        ApprovedWork: {
            /** Format: uuid */
            submissionId: string;
            /** @description The task it was handed in on. */
            task: {
                /** Format: uuid */
                id: string;
                /** @example T-12 */
                ref: string;
                title: string;
            };
            submittedBy: components["schemas"]["Person"] & unknown;
            /** @description The revision approved: its last. */
            revision: number;
            /**
             * @description The links and files of that revision: the pieces it delivers.
             * @example 1
             */
            pieces: number;
            /** Format: date-time */
            approvedAt: string;
        };
        /** @description The rule checks on a submission's latest revision. */
        Checks: {
            /** Format: uuid */
            submissionId: string;
            /** @description Its latest revision, which the rules read. */
            revision: number;
            deliverable: components["schemas"]["Deliverable"] & (Record<string, never> | null);
            /** @description What Troupe's rules find in it now, under the agreement in force: worked out on every read, so a new revision or a new agreement shows at once. */
            findings: components["schemas"]["Finding"][];
            /**
             * @description The codes of its blocking findings, each once.
             * @example [
             *       "deliverable_not_agreed"
             *     ]
             */
            blocking: string[];
            /** @description Whether approval waits: something blocks it, and its submitter has not escalated this revision. */
            held: boolean;
            /** @description Its submitter's escalation of the latest revision; or null. */
            escalation: {
                /** @description The blocking findings it overrides. */
                codes: string[];
                escalatedBy: components["schemas"]["Person"];
                /** Format: date-time */
                createdAt: string;
            } | null;
        };
        /** @description Something a check found in a delivery. */
        Finding: {
            /**
             * @description `rules`, Troupe's own checks; or `agent`, a teammate's Claude Code.
             * @enum {string}
             */
            source: "rules" | "agent";
            /**
             * @description Only a `blocking` finding from the rules holds approval, until the submitter escalates the work.
             * @enum {string}
             */
            severity: "blocking" | "warning" | "info";
            /** @example incomplete */
            code: string;
            /**
             * @description From `agent`, the agent's own words: show them as text.
             * @example This brings its deliverable to 2 of the 3 pieces it asks for.
             */
            message: string;
            /**
             * @description What in the delivery it is about, as `links.0`; null for all of it.
             * @example null
             */
            target: string | null;
        };
        EscalationOutcome: {
            submission: components["schemas"]["SubmissionSummary"] & unknown;
            checks: components["schemas"]["Checks"];
        };
        /** @description A request that teammates' Claude Code review a submission: one per submission, open while the work is open for review. */
        ReviewRequest: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            submissionId: string;
            requestedBy: components["schemas"]["Person"] & unknown;
            /** Format: date-time */
            createdAt: string;
        };
        AgentReviewList: {
            request: components["schemas"]["ReviewRequest"] & (Record<string, never> | null);
            /** @description Every revision's, the latest first. */
            items: components["schemas"]["AgentReview"][];
        };
        /** @description A teammate's Claude Code review of one revision: advice, which never approves work or holds its approval. */
        AgentReview: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            submissionId: string;
            /**
             * @description The revision it is about.
             * @example 1
             */
            revision: number;
            reviewer: components["schemas"]["Person"] & unknown;
            /** @enum {string} */
            verdict: "pass" | "fail";
            /** @description Each from `agent`, as posted. */
            findings: components["schemas"]["Finding"][];
            /** Format: date-time */
            createdAt: string;
        };
        AgreementPage: {
            items: components["schemas"]["Agreement"][];
            nextCursor: string | null;
        };
        Agreement: {
            /** Format: uuid */
            id: string;
            /**
             * @description 1 for the first agreement, then one more for each accepted amendment.
             * @example 2
             */
            version: number;
            /** @description The terms version it was made from. */
            proposalVersion: number;
            /**
             * Format: date-time
             * @description When it took effect: when its last member accepted the terms.
             */
            effectiveFrom: string;
            /**
             * Format: date
             * @example 2026-04-30
             */
            startDate: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            endDate: string | null;
            /**
             * Format: date
             * @description The day everyone posts their part.
             * @example 2026-04-30
             */
            releaseDate: string | null;
            notes: string | null;
            deliverables: components["schemas"]["Deliverable"][];
            /** @description What each member is paid. Members who joined since have no line until an amendment names them; members who left keep theirs until one drops them. */
            split: components["schemas"]["SplitLine"][];
            /**
             * @description Every amount in the terms is in it.
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description Every way the project makes money. */
            sources: components["schemas"]["RevenueSource"][];
            /** @description Whether approved costs are repaid before fixed amounts and shares. */
            costsRepaidFirst: boolean;
            /**
             * Format: uuid
             * @description Whose idea the project is, should it end without shipping.
             */
            conceptOwnerId: string;
            /**
             * @description What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or nothing (`forfeit`).
             * @enum {string}
             */
            leaverRule: "keep_approved" | "forfeit";
            acceptedBy: {
                /** Format: uuid */
                userId: string;
                /** Format: date-time */
                acceptedAt: string;
            }[];
        };
        ActivityPage: {
            items: components["schemas"]["Activity"][];
            nextCursor: string | null;
        };
        Activity: {
            /**
             * Format: uuid
             * @description The id of the event it records.
             */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description What happened, `<subject>.<verb>`: `project.created`, `invitation.sent`, `member.joining`, `member.joined`, `terms.proposed`, `agreement.created`, `project.activated` and more.
             * @example terms.proposed
             */
            type: string;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, or `system` when Troupe did it for them (an invitation expiring, an account deleted).
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /** @description What it is about, to link to; null when it names nothing. */
            object: {
                /**
                 * @description `project`, `membership`, `invitation`, `proposal` (of terms), `agreement`, `task`, `asset`, `task_proposal` or `role`, and more as Troupe grows.
                 * @example proposal
                 */
                kind: string;
                /** Format: uuid */
                id: string;
            } | null;
            /**
             * @description The event's facts, by type: ids, a title, a version, the fields that changed. Never secrets.
             * @example {
             *       "proposalId": "0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21",
             *       "version": 2
             *     }
             */
            data: {
                [key: string]: unknown;
            };
            audience: components["schemas"]["Audience"];
            /** Format: date-time */
            createdAt: string;
        };
        /** @description Who sees it: everyone in the project, those still joining too (news of the project itself: its roles, members, terms and agreements); the members, owners included (the work); the owners only; or the people named (a member who left and the members who stayed, for example). */
        Audience: {
            /** @enum {string} */
            kind: "everyone";
        } | {
            /** @enum {string} */
            kind: "members";
        } | {
            /** @enum {string} */
            kind: "owners";
        } | {
            /** @enum {string} */
            kind: "users";
            userIds: string[];
        };
        Task: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description Its number in its project, from 1 and never reused.
             * @example 12
             */
            number: number;
            /**
             * @description How people and their Claude Code name it, as in `claude "Work on Troupe task T-12"`.
             * @example T-12
             */
            ref: string;
            /** @example Cut the trailer */
            title: string;
            /** @description Markdown. */
            description: string | null;
            /**
             * @description `work` makes what was agreed; `ops` is an errand, such as booking a venue.
             * @enum {string}
             */
            kind: "work" | "ops";
            /**
             * Format: uuid
             * @description A current member, or nobody.
             */
            assigneeId: string | null;
            /**
             * Format: date
             * @description In the project's time zone.
             * @example 2026-04-30
             */
            dueDate: string | null;
            /**
             * @description Its column: `todo`, `in_progress`, `blocked` (with a reason), `in_review` (its work was submitted) or `done`.
             * @enum {string}
             */
            status: "todo" | "in_progress" | "blocked" | "in_review" | "done";
            /** @description What it is waiting for: set exactly while it is blocked. */
            blockedReason: string | null;
            /**
             * Format: date-time
             * @description When it last moved into done: set exactly while it is done.
             */
            doneAt: string | null;
            /** @enum {string} */
            priority: "low" | "normal" | "high" | "urgent";
            /**
             * @example [
             *       "edit"
             *     ]
             */
            labels: string[];
            /**
             * @description Its place in its column: sort a column by rank, then by id, comparing them as plain byte strings (not by locale).
             * @example i
             */
            rank: string;
            /** @description The key of the agreed deliverable it works towards. */
            deliverableKey: string | null;
            /** @description Whether it is done only once its submitted work passes review. */
            requiresReview: boolean;
            /** Format: uuid */
            createdBy: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change the task.
             * @example 1
             */
            version: number;
        };
        /** @description Defaults: kind `work`, priority `normal`, no review. It goes last in its column. */
        NewTask: {
            /**
             * @description Up to 200 characters, on one line.
             * @example Cut the trailer
             */
            title: string;
            /** @description Markdown, up to 20000 characters; null removes it. */
            description?: string | null;
            /** @enum {string} */
            kind?: "work" | "ops";
            /**
             * Format: uuid
             * @description A current member; null for nobody.
             */
            assigneeId?: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            dueDate?: string | null;
            /** @enum {string} */
            priority?: "low" | "normal" | "high" | "urgent";
            /**
             * @description Up to 10, each up to 30 characters; stored lowercase.
             * @example [
             *       "edit"
             *     ]
             */
            labels?: string[];
            /** @description The key of a deliverable in the current agreement; null unlinks. */
            deliverableKey?: string | null;
            /** @description Only owners turn it off (403 `not_allowed` for members). */
            requiresReview?: boolean;
            /**
             * @description The column it starts in, `todo` when left out. Not `in_review`; `done` only for a task that needs no review; `blocked` needs a reason.
             * @enum {string}
             */
            status?: "todo" | "in_progress" | "blocked" | "in_review" | "done";
            /**
             * @description What it waits for, up to 500 characters.
             * @example Waiting on the footage
             */
            blockedReason?: string;
        };
        TaskPage: {
            items: components["schemas"]["Task"][];
            nextCursor: string | null;
        };
        /** @description Fields left out stay as they are. Move a task with `.../move` instead. */
        TaskChanges: {
            /**
             * @description Up to 200 characters, on one line.
             * @example Cut the trailer
             */
            title?: string;
            /** @description Markdown, up to 20000 characters; null removes it. */
            description?: string | null;
            /** @enum {string} */
            kind?: "work" | "ops";
            /**
             * Format: uuid
             * @description A current member; null for nobody.
             */
            assigneeId?: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            dueDate?: string | null;
            /** @enum {string} */
            priority?: "low" | "normal" | "high" | "urgent";
            /**
             * @description Up to 10, each up to 30 characters; stored lowercase.
             * @example [
             *       "edit"
             *     ]
             */
            labels?: string[];
            /** @description The key of a deliverable in the current agreement; null unlinks. */
            deliverableKey?: string | null;
            /** @description Only owners turn it off (403 `not_allowed` for members). */
            requiresReview?: boolean;
            /**
             * @description Only while the task is blocked (409 `task_not_blocked` otherwise).
             * @example Waiting on the footage
             */
            blockedReason?: string;
        };
        TaskMove: {
            /**
             * @description Its column: `todo`, `in_progress`, `blocked` (with a reason), `in_review` (its work was submitted) or `done`.
             * @enum {string}
             */
            status: "todo" | "in_progress" | "blocked" | "in_review" | "done";
            /**
             * Format: uuid
             * @description The task in that column it goes after; null puts it first.
             */
            afterId: string | null;
            /** @description Needed to move a task into `blocked`; a blocked task moved within its column keeps its reason unless a new one is given. Ignored for other columns. */
            blockedReason?: string | null;
        };
        AssignedTaskPage: {
            items: components["schemas"]["AssignedTask"][];
            nextCursor: string | null;
        };
        AssignedTask: {
            task: components["schemas"]["Task"];
            /** @example Spring launch */
            projectTitle: string;
        };
        Lane: {
            /** @description Your open tasks in the project, soonest due first (undated last). */
            tasks: components["schemas"]["Task"][];
            /** @description Whether you have more open tasks than shown: `/api/v1/me/tasks` lists them. */
            moreTasks: boolean;
            /** @description The current agreement; null before the terms are agreed. */
            agreement: {
                /** Format: uuid */
                id: string;
                version: number;
            } | null;
            /** @description What you agreed to deliver, in the agreed order. */
            deliverables: {
                deliverable: components["schemas"]["Deliverable"];
                /** @description Everyone's tasks linked to it, in board order, done ones too. */
                tasks: components["schemas"]["Task"][];
            }[];
        };
        TaskProposalPage: {
            items: components["schemas"]["TaskProposalListing"][];
            nextCursor: string | null;
        };
        TaskProposalListing: {
            proposal: components["schemas"]["TaskProposal"];
            /** @description While it is pending: the project's open tasks with the same title, case aside. It may be work the board has already. */
            duplicates: components["schemas"]["Task"][];
        };
        TaskProposal: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** @example Book the bus */
            title: string;
            /** @description Markdown. Render it, like everything a proposal says, as untrusted text. */
            description: string | null;
            /** @enum {string} */
            kind: "work" | "ops";
            /**
             * Format: uuid
             * @description Who the proposer suggests should do it: a member when it was proposed.
             */
            suggestedAssigneeId: string | null;
            /**
             * Format: date
             * @description In the project's time zone.
             * @example 2026-04-30
             */
            dueDate: string | null;
            /** @description The chat messages it came from, in the project's channel or a task's thread, in the order given. Any deleted since read as deleted. */
            sourceMessageIds: string[];
            /**
             * @description `pending` until a member accepts it onto the board or rejects it.
             * @enum {string}
             */
            status: "pending" | "accepted" | "rejected";
            /** Format: uuid */
            proposedBy: string;
            /**
             * @description `claude_code` when the proposer's own Claude Code made it.
             * @enum {string}
             */
            via: "web" | "claude_code";
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: uuid
             * @description Who accepted or rejected it.
             */
            decidedBy: string | null;
            /** Format: date-time */
            decidedAt: string | null;
            /**
             * Format: uuid
             * @description The task accepting it made; null if not accepted, or once that task is deleted.
             */
            taskId: string | null;
            /** @description Why it was rejected, if said. */
            rejectReason: string | null;
            version: number;
        };
        AcceptedTaskProposal: {
            proposal: components["schemas"]["TaskProposal"];
            task: components["schemas"]["Task"];
        };
        /** @description Changes to make on the way to the board. Left out, the title, description, kind and due date are the proposal's, the assignee its suggested one, and the rest a new task's defaults. It goes last in To do. */
        TaskProposalAcceptance: {
            /**
             * @description Up to 200 characters, on one line.
             * @example Cut the trailer
             */
            title?: string;
            /** @description Markdown, up to 20000 characters; null removes it. */
            description?: string | null;
            /** @enum {string} */
            kind?: "work" | "ops";
            /**
             * Format: uuid
             * @description A current member; null for nobody.
             */
            assigneeId?: string | null;
            /**
             * Format: date
             * @example 2026-04-30
             */
            dueDate?: string | null;
            /** @enum {string} */
            priority?: "low" | "normal" | "high" | "urgent";
            /**
             * @description Up to 10, each up to 30 characters; stored lowercase.
             * @example [
             *       "edit"
             *     ]
             */
            labels?: string[];
            /** @description The key of a deliverable in the current agreement; null unlinks. */
            deliverableKey?: string | null;
            /** @description Only owners turn it off (403 `not_allowed` for members). */
            requiresReview?: boolean;
        };
        TaskProposalRejection: {
            /**
             * @description Why, up to 500 characters, for whoever proposed it.
             * @example We have this one already.
             */
            reason?: string | null;
        };
        NotePage: {
            items: components["schemas"]["Note"][];
            nextCursor: string | null;
        };
        Note: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** Format: uuid */
            taskId: string;
            author: components["schemas"]["Person"] & unknown;
            /**
             * @description Markdown. Render it as untrusted text.
             * @example Exported at 4K, 24 fps. The grade is `grades/spring.cube`.
             */
            body: string;
            /**
             * @description How it was written: `web` in the app, `claude_code` by the author's own Claude Code.
             * @enum {string}
             */
            via: "web" | "claude_code";
            /** Format: date-time */
            createdAt: string;
        };
        NewNote: {
            /**
             * @description Markdown, up to 10000 characters; not blank.
             * @example Exported at 4K, 24 fps.
             */
            body: string;
        };
        BriefPage: {
            items: components["schemas"]["Brief"][];
            nextCursor: string | null;
        };
        Brief: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description `daily`, each morning, or `on_demand`, asked for by an owner.
             * @enum {string}
             */
            kind: "daily" | "on_demand";
            /** Format: date */
            day: string;
            /** Format: date-time */
            since: string;
            /**
             * @description Plain text, on one line. Render it as untrusted text.
             * @example 2 tasks were finished since the last brief.
             */
            summary: string;
            /**
             * @description `template`, or `claude` when Troupe has an Anthropic API key.
             * @enum {string}
             */
            writer: "template" | "claude";
            /** @description The model that wrote the summary. */
            model: string | null;
            /**
             * Format: uuid
             * @description The message in the project's channel it was posted as; null for a quiet day's brief, which is kept but not posted.
             */
            messageId: string | null;
            /**
             * Format: uuid
             * @description Null for a daily brief.
             */
            requestedBy: string | null;
            facts: components["schemas"]["BriefFacts"];
            /** Format: date-time */
            createdAt: string;
        };
        BriefFacts: {
            /**
             * Format: date
             * @description The project's date the brief is for.
             */
            day: string;
            /**
             * Format: date-time
             * @description Work done after this counts as done.
             */
            since: string;
            done: components["schemas"]["BriefTaskList"];
            inProgress: components["schemas"]["BriefTaskList"];
            blocked: components["schemas"]["BlockedBriefTaskList"];
            inReview: components["schemas"]["BriefTaskList"];
            overdue: components["schemas"]["BriefTaskList"];
            dueSoon: components["schemas"]["BriefTaskList"] & unknown;
            proposals: components["schemas"]["BriefProposalList"];
            /** @description The open terms, and who has yet to accept them. */
            terms: {
                version: number;
                waitingOn: components["schemas"]["BriefPerson"][];
            } | null;
        };
        BriefTaskList: {
            /** @description The first 5; `total` counts them all. */
            items: components["schemas"]["BriefTask"][];
            total: number;
        };
        BriefTask: {
            /** Format: uuid */
            taskId: string;
            /** @example T-4 */
            ref: string;
            title: string;
            assignee: components["schemas"]["BriefPerson"];
            /** Format: date */
            dueDate: string | null;
        };
        BriefPerson: {
            /** Format: uuid */
            userId: string;
            /** @description Their name when the brief was written. */
            name: string;
        } | null;
        BlockedBriefTaskList: {
            /** @description The first 5; `total` counts them all. */
            items: components["schemas"]["BlockedBriefTask"][];
            total: number;
        };
        BlockedBriefTask: components["schemas"]["BriefTask"] & {
            /** @description Why it is blocked, as its people put it. */
            reason: string;
        };
        BriefProposalList: {
            /** @description The first 5; `total` counts them all. */
            items: components["schemas"]["BriefProposal"][];
            total: number;
        };
        BriefProposal: {
            /** Format: uuid */
            proposalId: string;
            title: string;
            proposedBy: components["schemas"]["BriefPerson"];
        };
        BriefRequested: {
            /**
             * Format: uuid
             * @description The brief, once it is written.
             */
            briefId: string;
        };
        MoneySummary: {
            /** Format: uuid */
            projectId: string;
            /** Format: date-time */
            from: string | null;
            /** Format: date-time */
            to: string | null;
            sources: components["schemas"]["MoneySource"][];
            /** @description The terms' currency first, then any other money moved in. */
            currencies: components["schemas"]["CurrencyMoney"][];
            /** @description Everyone the page names. */
            people: {
                /** Format: uuid */
                userId: string;
                displayName: string;
                handle: string | null;
            }[];
        };
        /** @description A source of the terms in force, one only older versions name, or a key income counts under that no version names. */
        MoneySource: {
            key: string;
            /** @description As the terms name it; the key for an unknown one. */
            label: string;
            /**
             * @description Null for a key no version of the terms names. A `kept` source's money stays with each member, where Troupe never sees it: its numbers are only what was paid in through Troupe under it, usually none.
             * @enum {string|null}
             */
            kind: "through_troupe" | "kept" | "settled_up" | null;
        };
        CurrencyMoney: {
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            income: components["schemas"]["IncomeMoney"];
            /** @description The campaign, now; null without one in this currency. */
            backing: {
                backers: number;
                /** @description What standing pledges add up to now, those collected included. */
                pledgedCents: number;
            } | null;
            costs: components["schemas"]["CostMoney"];
            held: components["schemas"]["HeldMoney"];
            /** @description What payouts paid out of shares and fixed amounts, less refunds since: members' `earnedCents` add up to it. */
            paidOutCents: number;
            /** @description Newest first. */
            payouts: components["schemas"]["MoneyPayout"][];
            /** @description What a payout would pay now, worked out as Troupe proposes one; null with nothing to pay out, or while a payout waits for approval, which `payouts` has. Paying it still needs everyone's approval. */
            preview: components["schemas"]["Statement"] | null;
            /** @description Everyone who works in the project, in the order they joined, then anyone else money moved for, such as someone who left. */
            members: components["schemas"]["MemberMoney"][];
        };
        IncomeMoney: {
            total: components["schemas"]["MoneyFlow"];
            byKind: {
                pledge: components["schemas"]["MoneyFlow"];
                sale: components["schemas"]["MoneyFlow"];
                settle_up: components["schemas"]["MoneyFlow"];
            };
            /** @description Each source in the order of the summary's `sources`. */
            bySource: (components["schemas"]["MoneyFlow"] & {
                key: string;
            })[];
        };
        /** @description Money paid in and what became of it, to the cent the ledger holds. */
        MoneyFlow: {
            /** @description How many payments: one per payer's payment. */
            payments: number;
            /** @description What payers paid. */
            grossCents: number;
            /** @description What Stripe kept: the payments' fees, and those of their refunds and disputes. */
            feeCents: number;
            /** @description What went back to payers, less refunds that failed. */
            refundedCents: number;
            /** @description What disputes took, less what they gave back. */
            disputedCents: number;
            /** @description What is left: the gross less all of the above. */
            netCents: number;
        };
        CostMoney: {
            /** @description Costs everyone approved that go ahead. */
            approved: number;
            approvedCents: number;
            paidIn: components["schemas"]["MoneyFlow"] & unknown;
            /** @description What went to the costs' buyers. */
            releasedCents: number;
            /** @description What payouts sent people to repay their shares of costs. */
            repaidCents: number;
            /** @description Cost money held now: paid in, not released or refunded yet. */
            heldCents: number;
        };
        HeldMoney: {
            /** @description Everything the project holds now. */
            totalCents: number;
            /** @description Of which, cost money. */
            costsCents: number;
            /** @description Of which, approved transfers not sent yet. */
            waitingCents: number;
            /** @description Of which, what the next payout would pay out. */
            toPayOutCents: number;
        };
        /** @description A payout as the money page lists it: `GET …/payouts/{payoutId}` has the rest. */
        MoneyPayout: {
            /** Format: uuid */
            id: string;
            number: number;
            /** @enum {string} */
            status: "proposed" | "approved" | "paying" | "paid" | "declined";
            statementVersion: number;
            /** @description What its statement pays out, held lines included. */
            heldCents: number;
            /** @description What its lines pay people: all but `held`. */
            paidOutCents: number;
            lines: components["schemas"]["StatementLine"][];
            payees: components["schemas"]["Payee"][];
            /**
             * Format: uuid
             * @description Null when Troupe proposed it.
             */
            proposedBy: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            approvedAt: string | null;
            /** Format: date-time */
            declinedAt: string | null;
            /** Format: date-time */
            paidAt: string | null;
        };
        /** @description Where some of the money goes, in the order the terms pay it: `cost_repaid`, what a member paid of an approved cost, when the terms repay costs first; `fixed`, a fixed amount, as far as it is earned and not paid already; `share`, a member's share of what is left, by the agreement version the income was paid under, as far as their approved work earned it; and `held`, what nobody earned yet, which stays for a later payout. Stripe's fees were taken from each payment already. */
        StatementLine: {
            /** @enum {string} */
            kind: "cost_repaid";
            /** Format: uuid */
            userId: string;
            /** Format: uuid */
            costId: string;
            cents: number;
        } | {
            /** @enum {string} */
            kind: "fixed";
            /** Format: uuid */
            userId: string;
            cents: number;
        } | {
            /** @enum {string} */
            kind: "share";
            /** Format: uuid */
            userId: string;
            agreementVersion: number;
            cents: number;
        } | {
            /** @enum {string} */
            kind: "held";
            agreementVersion: number;
            cents: number;
        };
        Payee: {
            /** Format: uuid */
            userId: string;
            /** @description Everything their lines give them. */
            grossCents: number;
            /** @description What it keeps back of what they owe the project, after a refund took back more than Stripe could reverse of an earlier transfer. */
            recoveredCents: number;
            /** @description What their transfer sends. */
            transferCents: number;
            /** @description Of the transfer, what repays them for costs they paid. */
            costRepaidCents: number;
        };
        Statement: {
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description What the project holds for paying out in this currency, after fees, refunds and what earlier payouts sent: its lines add up to it exactly. */
            heldCents: number;
            /** @description The income it pays out, oldest first; what `held` lines keep is not in it. */
            income: components["schemas"]["StatementIncome"][];
            lines: components["schemas"]["StatementLine"][];
            /** @description What each person gets, in all. */
            payees: components["schemas"]["Payee"][];
        };
        StatementIncome: {
            /** Format: uuid */
            incomeId: string;
            /** @description The agreement in force when it was paid; null when none was. */
            agreementVersion: number | null;
            /** @description What this payout pays out of it. */
            cents: number;
        };
        /** @description One person's money in the project, in one currency. */
        MemberMoney: {
            /** Format: uuid */
            userId: string;
            /** @description What the terms in force pay them; null when they are not in them. */
            pay: {
                /** @enum {string} */
                kind: "share";
                bps: number;
            } | {
                /** @enum {string} */
                kind: "fixed";
                cents: number;
            } | {
                /** @enum {string} */
                kind: "credit";
            } | null;
            /** @description Their shares and fixed amounts in paid-out payouts, less what refunds took back since. */
            earnedCents: number;
            /** @description What payouts repaid them for their shares of costs, less refunds since. */
            costsRepaidCents: number;
            /** @description What Troupe's transfers sent them. */
            sentCents: number;
            /** @description What came back of those transfers after refunds. */
            reversedCents: number;
            /** @description Approved for them, and not sent yet. */
            waitingCents: number;
            /** @description What they owe the project after a refund Stripe couldn't take back from them: their next pay in it comes off it first. */
            owedCents: number;
            /** @description Their shares of costs whose money went to the buyer, the buyer's included. */
            costsPaidCents: number;
            /** @description The backers their link brought. */
            backers: number;
            /** @description What those backers paid. */
            backedCents: number;
            /** @description The buyers their link brought. */
            buyers: number;
            /** @description What those buyers paid. */
            boughtCents: number;
        };
        Earnings: {
            /** @description In all, by currency. */
            totals: components["schemas"]["OwnMoney"][];
            projects: {
                project: {
                    /** Format: uuid */
                    id: string;
                    title: string;
                };
                money: components["schemas"]["OwnMoney"][];
            }[];
        };
        /** @description Your own money, in one currency, as `MemberMoney` has it. */
        OwnMoney: {
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            earnedCents: number;
            costsRepaidCents: number;
            sentCents: number;
            reversedCents: number;
            waitingCents: number;
            owedCents: number;
        };
        IncomePage: {
            items: components["schemas"]["Income"][];
            nextCursor: string | null;
        };
        /** @description One payment into the project (#39), recorded once when Stripe says it succeeded. It is never split here: a payout splits it by its agreement version. */
        Income: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description A pledge (#98), a sale (#38), or a settle-up of money one member received (#100).
             * @enum {string}
             */
            kind: "pledge" | "sale" | "settle_up";
            /** @description The revenue source of the terms it counts under. */
            sourceKey: string;
            /**
             * Format: uuid
             * @description The pledge, sale or settle-up it pays for.
             */
            originId: string | null;
            /** @description The ref code of the member whose link brought the payer, if one did. */
            refCode: string | null;
            /** @example pi_1Q2w3E4r5T6y7U8i */
            paymentIntentId: string;
            /** @example ch_1Q2w3E4r5T6y7U8i */
            chargeId: string;
            /** @description What the payer paid. */
            amountCents: number;
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            settlement: components["schemas"]["Settlement"];
            /** @description How much went back to the payer. */
            refundedCents: number;
            /** @description Its dispute's status, as Stripe has it: `needs_response`, `won`, `lost`… */
            disputeStatus: string | null;
            /**
             * @description `pending_fee` until Troupe has read what Stripe kept, then `recorded`, `partially_refunded` or `refunded`; `disputed` while a dispute is open, and once one is lost.
             * @enum {string}
             */
            status: "pending_fee" | "recorded" | "partially_refunded" | "refunded" | "disputed";
            /** @description The version of the agreement in force when it was paid; a payout splits it by that. */
            agreementVersion: number | null;
            /** @description Owners only; null for everyone else. */
            payerEmail: string | null;
            /**
             * @description ISO 3166 alpha-2. Owners only; null for everyone else.
             * @example CA
             */
            payerCountry: string | null;
            /** Format: date-time */
            paidAt: string;
            /** Format: date-time */
            recordedAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        /** @description Null while `pending_fee`. */
        Settlement: {
            /** @example txn_1Q2w3E4r5T6y7U8i */
            balanceTransactionId: string;
            grossCents: number;
            /** @description What Stripe kept. */
            feeCents: number;
            /** @description What the project holds of it. */
            netCents: number;
            /**
             * @description The currency Stripe settled it in: the payment's own, unless Stripe converted it.
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
        } | null;
        IncomeDetail: {
            income: components["schemas"]["Income"];
            entries: components["schemas"]["LedgerEntry"][];
        };
        /** @description One line of the project's ledger (#39), which is append-only: a correction is a new entry. */
        LedgerEntry: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** @enum {string} */
            kind: "income" | "fee" | "refund" | "refund_fee" | "refund_reversal" | "dispute" | "dispute_reversal" | "dispute_fee" | "cost_contribution" | "cost_release" | "cost_repaid" | "transfer" | "transfer_reversal";
            /** @description Money in is positive, money out negative. */
            cents: number;
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** Format: uuid */
            incomeId: string | null;
            /** Format: uuid */
            memberId: string | null;
            /** @description The Stripe balance transaction it mirrors; null for Troupe's own movements. */
            balanceTransactionId: string | null;
            /**
             * Format: date-time
             * @description When the money moved.
             */
            occurredAt: string;
            /** Format: date-time */
            recordedAt: string;
        };
        LedgerPage: {
            holdings: components["schemas"]["Holding"][];
            refundsOwed: components["schemas"]["RefundsOwed"][];
            items: components["schemas"]["LedgerEntry"][];
            nextCursor: string | null;
        };
        /** @description What the project holds in one currency. */
        Holding: {
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            cents: number;
        };
        /** @description Refunds the project owes its backers in one currency (#99), once its campaign failed after collecting or the project was cancelled: owed until each goes out, a failed one retried. */
        RefundsOwed: {
            /**
             * @example usd
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /** @description What goes back: what each backer paid, less the fee Stripe kept, or what they paid while the ledger doesn't know the fee yet. */
            cents: number;
            /** @description How many backers it goes to. */
            backers: number;
        };
        /** @description One comparison of the project's ledger with Stripe's payments of the last three days (#39). */
        Reconciliation: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * Format: uuid
             * @description The owner who asked for it; null for the daily sweep.
             */
            requestedBy: string | null;
            /** Format: date-time */
            windowStart: string;
            /** Format: date-time */
            windowEnd: string;
            /** @description The project's payments compared. */
            checked: number;
            /** @description The ones recorded because the ledger was missing them. */
            recorded: number;
            /** @description What still differs from Stripe after recording and syncing: up to 100. */
            mismatches: components["schemas"]["Mismatch"][];
            /** Format: date-time */
            createdAt: string;
        };
        Mismatch: {
            /** @enum {string} */
            code: "not_recorded" | "amount_differs" | "fee_pending" | "refunds_differ" | "dispute_differs";
            paymentIntentId: string;
            /** Format: uuid */
            incomeId: string | null;
            message: string;
        };
        ReconciliationPage: {
            items: components["schemas"]["Reconciliation"][];
            nextCursor: string | null;
        };
        /** @description Your Stripe connected account, which Troupe pays your cut through (#37). One per person. */
        PayoutAccount: {
            /**
             * @description Where you live, as its two-letter code. Stripe can't change it later.
             * @example CA
             */
            country: string;
            /**
             * @description `onboarding` until you finish Stripe's pages; `restricted` while Stripe needs more from you or is checking it; `enabled` once Troupe can send money to it; `disabled` when Stripe rejected it.
             * @enum {string}
             */
            status: "onboarding" | "restricted" | "enabled" | "disabled";
            /** @description Whether Troupe can send money to it. */
            transfersActive: boolean;
            /** @description Whether Stripe pays out what it holds to your bank. */
            payoutsEnabled: boolean;
            /** @description Whether you finished Stripe's onboarding. */
            detailsSubmitted: boolean;
            /**
             * @description What Stripe still needs from you, by Stripe's names for it. You give it on Stripe's pages, which the onboarding link opens: Troupe never sees your bank or identity details.
             * @example [
             *       "external_account"
             *     ]
             */
            requirementsDue: string[];
            /**
             * @description Stripe's reason for disabling it, such as `rejected.other`.
             * @example null
             */
            disabledReason: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        CreatePayoutAccount: {
            /**
             * @description Where you live, as its two-letter code. Stripe can't change it later, so choose with care.
             * @example CA
             */
            country: string;
        };
        AccountLink: {
            /**
             * Format: uri
             * @description Open it at once: it works once.
             */
            url: string;
            /**
             * Format: date-time
             * @description When it stops working, within minutes; null when Stripe does not say.
             */
            expiresAt: string | null;
        };
        /** @description The project's campaign (#97): all or nothing, so backers' cards are charged only if pledges reach the goal by the deadline. Never a backer's email or card. */
        Campaign: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description `draft` while the owners write it; `live` once launched. At the deadline it `failed` under its goal, and is `collecting` at or over it, while each card is charged; `funded` once what it collected reaches the goal, or `failed` if that never happens within the week backers have to pay a failed charge. `cancelled` when owners cancelled it while live, or with the project after it collected (#99), when every backer who paid is refunded.
             * @enum {string}
             */
            status: "draft" | "live" | "collecting" | "funded" | "failed" | "cancelled";
            goalCents: number;
            /**
             * @description What pledges are in: the campaign's once live; while a draft, the agreement's, or null without one.
             * @example usd
             * @enum {string|null}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud" | null;
            /** Format: date-time */
            deadline: string;
            /**
             * Format: date-time
             * @description When new pledges stop: an hour before the deadline.
             */
            pledgesCloseAt: string;
            /** @description The agreement's source that backing is; set at launch when the draft has none. */
            sourceKey: string | null;
            rewards: components["schemas"]["Reward"][];
            /** @description Pledges that stand: active ones, and once charging began, those not given up. */
            backers: number;
            /** @description What they add up to. */
            pledgedCents: number;
            /** @description What charging pledges brought in so far: the paid ones (#98). */
            collectedCents: number;
            /** @description Who brought the pledges, most money first. A link that brought none is not here. */
            referrals: components["schemas"]["CampaignReferral"][];
            /** Format: date-time */
            launchedAt: string | null;
            /** Format: uuid */
            launchedBy: string | null;
            /**
             * Format: date-time
             * @description Until when backers whose charge failed can still pay: a week after the deadline, once charging began; null before.
             */
            collectUntil: string | null;
            /**
             * Format: date-time
             * @description When it was funded, failed or cancelled.
             */
            endedAt: string | null;
            /**
             * Format: uuid
             * @description Who cancelled it: an owner while it was live, or the last member to approve cancelling the project (#99). Null when Troupe ended it, the 90-day rule included.
             */
            endedBy: string | null;
            /**
             * Format: date-time
             * @description When it settled: once the week to pay was over, with unpaid pledges dropped and the ending final; or, after its project was cancelled (#99), with every pledge let go or its refund under way. Null again when a project is cancelled, until Troupe settles its campaign, within minutes.
             */
            settledAt: string | null;
            /** Format: uuid */
            createdBy: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change or launch it.
             * @example 1
             */
            version: number;
        };
        Reward: {
            /** Format: uuid */
            id: string;
            title: string;
            description: string | null;
            minimumCents: number;
            /** @description Null for no limit. */
            limit: number | null;
            /** @description Pledges that stand: active ones, and once charging began, those not given up. */
            backers: number;
            /** @description What they add up to. */
            pledgedCents: number;
            /** @description Pledges that hold it now, against its limit: active ones, and ones whose Checkout is still open. */
            held: number;
        };
        /** @description The pledges one member's link brought. */
        CampaignReferral: {
            /** @description The referral code that brought them; null for pledges no member's link did. */
            refCode: string | null;
            /**
             * Format: uuid
             * @description The member who holds the code now; null for none.
             */
            userId: string | null;
            /** @description Pledges that stand: active ones, and once charging began, those not given up. */
            backers: number;
            /** @description What they add up to. */
            pledgedCents: number;
        };
        CampaignInput: {
            /**
             * @description What pledges must reach by the deadline for any card to be charged.
             * @example 500000
             */
            goalCents: number;
            /**
             * Format: date-time
             * @description When the campaign ends: at least a day after it launches, and at most 60 days after.
             * @example 2027-01-15T18:00:00Z
             */
            deadline: string;
            /** @description The key of the agreement's source that backing is, paid through Troupe. Leave it out when the agreement has one such source: the launch takes it. */
            sourceKey?: string | null;
            /** @description Every reward, in order, up to 10: one left out is gone. */
            rewards: components["schemas"]["RewardInput"][];
        };
        RewardInput: {
            /**
             * Format: uuid
             * @description One of the draft's rewards, to keep it; leave it out for a new one.
             */
            id?: string;
            /** @example Your name in the credits */
            title: string;
            description?: string | null;
            /**
             * @description The least a pledge for it takes, in cents: from $1 to $10,000.
             * @example 2500
             */
            minimumCents: number;
            /** @description How many backers it takes at most; leave it out for no limit. */
            limit?: number | null;
        };
        /** @description A request to cancel a funded project (#99) and refund its backers what they paid, less the fee Stripe kept on each payment. */
        CancelRequest: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * Format: uuid
             * @description The owner who asked.
             */
            requestedBy: string;
            /** @description Why, as they wrote it. */
            reason: string;
            /**
             * @description `open` while everyone who works in the project decides; `approved` once all of them did, which cancelled the project; `declined` by one of them; `withdrawn` by whoever asked; `lapsed` when the team changed or the project ended another way.
             * @enum {string}
             */
            status: "open" | "approved" | "declined" | "withdrawn" | "lapsed";
            /** @description Who approved, in order: whoever asked first. */
            approvals: components["schemas"]["CancelApproval"][];
            /** @description Who works in the project and has not approved yet; empty once it ended. */
            awaiting: string[];
            /**
             * Format: uuid
             * @description Who ended it: the last to approve, whoever declined, or whoever withdrew it. Null while open, and when it lapsed.
             */
            decidedBy: string | null;
            /** Format: date-time */
            decidedAt: string | null;
            /**
             * @description Why it lapsed: someone joined or left the work, or the project was completed, or cancelled by the 90-day rule.
             * @enum {string|null}
             */
            lapseReason: "member_joined" | "member_left" | "project_completed" | "project_cancelled" | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            version: number;
        };
        CancelApproval: {
            /** Format: uuid */
            userId: string;
            /** Format: date-time */
            at: string;
        };
        CancelRequestInput: {
            /**
             * @description Why the project should be cancelled: 1 to 2000 characters.
             * @example We can't finish the film: our lead has left and the location fell through.
             */
            reason: string;
        };
        CancelDecision: {
            /**
             * Format: uuid
             * @description The request you decide on, as you read it: if it ended meanwhile, 409 `cancel_request_closed`.
             */
            requestId: string;
        };
        CostPage: {
            items: components["schemas"]["Cost"][];
            nextCursor: string | null;
        };
        /** @description A shared cost (#42): what a task's work costs, and what each owner and member pays of it. Members pay it, never backers. */
        Cost: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * Format: uuid
             * @description The task whose work it pays for; null once that task is deleted.
             */
            taskId: string | null;
            /**
             * Format: uuid
             * @description Whoever created the task, who proposed it.
             */
            proposedBy: string;
            /** @description What the money is for. */
            purpose: string;
            totalCents: number;
            /**
             * @description The currency of the agreement in force when it was proposed.
             * @enum {string}
             */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /**
             * Format: date-time
             * @description By when every share is to be paid.
             */
            deadline: string;
            /**
             * Format: uuid
             * @description The member who pays the vendor, and receives what the others paid.
             */
            buyerId: string;
            /** @description Whether the buyer shows a receipt once the money is released. */
            receiptRequired: boolean;
            /** @description One for each owner and member, in the order they joined, adding up to the total: zero for anyone who pays none of it. */
            shares: components["schemas"]["CostShare"][];
            /** @description 1, then one more with each counter-offer. Approving names it. */
            version: number;
            /**
             * Format: uuid
             * @description Who proposed this version.
             */
            versionBy: string;
            /** @description Who approved this version, in order: whoever proposed it first. */
            approvals: components["schemas"]["CostApproval"][];
            /** @description Who has yet to approve this version; empty once the cost is no longer open. */
            awaiting: string[];
            /**
             * @description `open` while everyone with a share decides; `approved` once all of them approved the same version, after which it stays as it is; `funding` once Troupe asked each of them but its buyer for their share (#43); `funded` once every share is paid; `released` once Troupe sent what they paid, less Stripe's fees, to its buyer (#44); `completed` once the buyer showed what they spent. `declined` by one of them; `cancelled` by whoever proposed it, an owner, or Troupe when the team changed, the project ended, its deadline passed before everyone paid, or its buyer couldn't be paid in time; then `refunding` while Troupe gives back what members paid, less Stripe's fees, and `refunded` once it has.
             * @enum {string}
             */
            status: "open" | "approved" | "funding" | "funded" | "released" | "completed" | "declined" | "cancelled" | "refunding" | "refunded";
            /**
             * Format: uuid
             * @description Who ended it: the last to approve, whoever declined, or whoever cancelled it. Null while open, and when Troupe cancelled it.
             */
            decidedBy: string | null;
            /** Format: date-time */
            decidedAt: string | null;
            /** @description Why it was declined or cancelled, as they wrote it. */
            reason: string | null;
            /**
             * @description Why Troupe cancelled it: someone joined or left the work, or the project was completed while it was open, or cancelled; its deadline passed before everyone paid; or its buyer's payout account couldn't receive the money in time (#44).
             * @enum {string|null}
             */
            lapseReason: "member_joined" | "member_left" | "project_completed" | "project_cancelled" | "deadline_passed" | "buyer_not_ready" | null;
            /**
             * Format: date-time
             * @description When the last share was paid, or when it was approved with none to pay.
             */
            fundedAt: string | null;
            /**
             * Format: date-time
             * @description When Troupe first held the money for its buyer, whose payout account couldn't receive it yet: it is cancelled unless the account can a week after funding, or by the deadline if later.
             */
            releaseHeldAt: string | null;
            /**
             * Format: date-time
             * @description When Troupe released the money to its buyer: it can't be cancelled after.
             */
            releasedAt: string | null;
            receipt: components["schemas"]["CostReceipt"];
            /**
             * Format: date-time
             * @description When everyone heard that its buyer hadn't shown what they spent, 14 days after the release: once only.
             */
            receiptRemindedAt: string | null;
            /**
             * Format: date-time
             * @description When everything members paid for it was given back.
             */
            refundedAt: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        CostShare: {
            /** Format: uuid */
            userId: string;
            /** @description What they pay, in cents: 0 or more. */
            amountCents: number;
        };
        CostApproval: {
            /** Format: uuid */
            userId: string;
            /** Format: date-time */
            at: string;
        };
        /** @description Once completed: what the buyer showed they spent. */
        CostReceipt: {
            /**
             * Format: uuid
             * @description The receipt: one of the project's files or links. Null when the cost needs none and its buyer showed none, or once the file is deleted.
             */
            assetId: string | null;
            /** @description What the buyer says they spent, in cents of the cost's currency. */
            spentCents: number;
            /** @description What the buyer wrote with it. */
            note: string | null;
            /** Format: date-time */
            at: string;
        } | null;
        /** @description A shared cost (#42): what a task's work costs, and what each owner and member pays of it. Members pay it, never backers. */
        CostDetail: components["schemas"]["Cost"] & {
            /** @description Once everyone approved it, what each member with a share was asked for, in join order: everyone but its buyer, who pays the vendor. Empty before. */
            contributions: components["schemas"]["CostContribution"][];
        };
        /** @description Who was asked for their share, and whether they paid it: never how they paid. */
        CostContribution: {
            /** Format: uuid */
            userId: string;
            /** @description What they were asked for, in cents. */
            amountCents: number;
            /**
             * @description `requested` until they pay it; `paid`; `cancelled` when the cost ended before they paid; `refunded` once what they paid went back to them, less Stripe's fee.
             * @enum {string}
             */
            status: "requested" | "paid" | "refunded" | "cancelled";
            /** Format: date-time */
            paidAt: string | null;
            /**
             * Format: date-time
             * @description When what they paid, less Stripe's fee, went to the cost's buyer (#44).
             */
            releasedAt: string | null;
            /**
             * Format: date-time
             * @description When what they paid, less Stripe's fee, went back to them (#44).
             */
            refundedAt: string | null;
        };
        CostInput: {
            /**
             * Format: uuid
             * @description A task you created, whose work the money is for.
             */
            taskId: string;
            /**
             * @description What the money is for, on one line: 1 to 200 characters.
             * @example Studio rental for the shoot
             */
            purpose: string;
            /**
             * @description What it costs in all, in cents: from one unit of the currency to what the deployment allows (`COST_MAX_CENTS`, 10,000 units unless set).
             * @example 50000
             */
            totalCents: number;
            /**
             * Format: date-time
             * @description By when every share is to be paid: 1 to 60 days away.
             * @example 2027-01-15T18:00:00Z
             */
            deadline: string;
            /**
             * Format: uuid
             * @description The owner or member who pays the vendor: whoever proposes it if left out.
             */
            buyerId?: string;
            /** @description Whether the buyer shows a receipt once the money is released: yes if left out. */
            receiptRequired?: boolean;
            /** @description One for each owner and member, all as amounts that add up to the total, or all as basis points that add up to 10000. One member covers it all with zeros for the rest. */
            shares: components["schemas"]["CostShareInput"][];
        };
        CostShareInput: {
            /**
             * Format: uuid
             * @description An owner or member of the project.
             */
            userId: string;
            /**
             * @description What they pay, in cents: 0 or more. Give this, or `bps`, for every share.
             * @example 2500
             */
            amountCents?: number;
            /**
             * @description Their part of the total, in basis points: 0 to 10000. Troupe turns these into amounts that add up to the total to the cent, the leftover cents to the largest parts.
             * @example 5000
             */
            bps?: number;
        };
        /** @description What the next version changes: anything left out stays as it was. */
        CostCounter: {
            /** @description The version you answer, as you read it: one superseded meanwhile is 409 `cost_version_superseded`. */
            basedOnVersion: number;
            /**
             * @description What the money is for, on one line: 1 to 200 characters.
             * @example Studio rental for the shoot
             */
            purpose?: string;
            /**
             * @description What it costs in all, in cents: from one unit of the currency to what the deployment allows (`COST_MAX_CENTS`, 10,000 units unless set).
             * @example 50000
             */
            totalCents?: number;
            /**
             * Format: date-time
             * @description By when every share is to be paid: 1 to 60 days away.
             * @example 2027-01-15T18:00:00Z
             */
            deadline?: string;
            /**
             * Format: uuid
             * @description The owner or member who pays the vendor: whoever proposes it if left out.
             */
            buyerId?: string;
            /** @description Whether the buyer shows a receipt once the money is released: yes if left out. */
            receiptRequired?: boolean;
            /** @description One for each owner and member, all as amounts that add up to the total, or all as basis points that add up to 10000. One member covers it all with zeros for the rest. */
            shares?: components["schemas"]["CostShareInput"][];
        };
        CostApprovalInput: {
            /** @description The version you answer, as you read it: one superseded by a counter-offer meanwhile is 409 `cost_version_superseded`. */
            version: number;
        };
        CostDecline: {
            /** @description The version you answer, as you read it: one superseded by a counter-offer meanwhile is 409 `cost_version_superseded`. */
            version: number;
            /**
             * @description Why, for everyone in the project to read: 1 to 1000 characters.
             * @example We can borrow the gear instead.
             */
            reason: string;
        };
        CostCancel: {
            /**
             * @description Why, for everyone in the project to read: 1 to 1000 characters.
             * @example We can borrow the gear instead.
             */
            reason: string;
        };
        CostReceiptInput: {
            /**
             * Format: uuid
             * @description The receipt: one of the project's files or links, added first. Needed when the cost needs a receipt (422 `cost_receipt_invalid`); 404 `asset_not_found` for none.
             */
            assetId?: string | null;
            /** @description What you spent, in cents of the cost's currency: from 0 up to the most a cost is. */
            spentCents: number;
            /** @description Anything to say with it: 1 to 1000 characters. */
            note?: string | null;
        };
        /** @description Every change to a cost, oldest first. */
        CostHistory: {
            items: components["schemas"]["CostChange"][];
        };
        /** @description One change in a cost's history (#44): by a person, by hand, or by one of Troupe's rules. */
        CostChange: {
            /** Format: uuid */
            id: string;
            /**
             * @description What it was before; null when it was proposed.
             * @enum {string|null}
             */
            from: "open" | "approved" | "funding" | "funded" | "released" | "completed" | "declined" | "cancelled" | "refunding" | "refunded" | null;
            /** @enum {string} */
            to: "open" | "approved" | "funding" | "funded" | "released" | "completed" | "declined" | "cancelled" | "refunding" | "refunded";
            /** @description Its version after the change. */
            version: number;
            /** @description Who changed it, and how; null when one of Troupe's rules did. */
            by: {
                /** Format: uuid */
                userId: string;
                /** @enum {string} */
                via: "web" | "claude_code";
            } | null;
            /**
             * @description The rule that changed it, when nobody did: `shares_asked`, `nothing_owed`, `all_paid`, `release_held`, `released`, `receipt_overdue`, `refunds_started`, `all_refunded`, or why Troupe cancelled it.
             * @enum {string|null}
             */
            rule: "shares_asked" | "nothing_owed" | "all_paid" | "release_held" | "released" | "receipt_overdue" | "refunds_started" | "all_refunded" | "member_joined" | "member_left" | "project_completed" | "project_cancelled" | "deadline_passed" | "buyer_not_ready" | null;
            /** @description Small facts about the change, such as amounts: never money ids. */
            details: {
                [key: string]: string | number | boolean | null;
            };
            /** Format: date-time */
            at: string;
        };
        ContributionPage: {
            items: components["schemas"]["Contribution"][];
            nextCursor: string | null;
        };
        /** @description Your share of a cost everyone approved (#43), paid through Stripe Checkout. Your payment details stay with Stripe. */
        Contribution: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            projectTitle: string;
            /** Format: uuid */
            costId: string;
            /** @description What the cost is for. */
            purpose: string;
            /** @description Your share, in cents: above 0. */
            amountCents: number;
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /**
             * Format: date-time
             * @description By when the cost's shares are paid.
             */
            deadline: string;
            /**
             * Format: uuid
             * @description Who buys what the cost is for.
             */
            buyerId: string;
            /**
             * @description `funding` while its shares are paid; `funded` once every one of them is.
             * @enum {string}
             */
            costStatus: "open" | "approved" | "funding" | "funded" | "released" | "completed" | "declined" | "cancelled" | "refunding" | "refunded";
            /**
             * @description `requested` until you pay it; `paid`; `cancelled` when the cost ended before you paid; `refunded` once what you paid went back to you.
             * @enum {string}
             */
            status: "requested" | "paid" | "refunded" | "cancelled";
            /** Format: date-time */
            paidAt: string | null;
            /** Format: date-time */
            cancelledAt: string | null;
            /**
             * Format: date-time
             * @description When Troupe asked you for it.
             */
            createdAt: string;
        };
        ContributionCheckout: {
            /**
             * Format: uri
             * @description Stripe's page, where you pay your share.
             */
            url: string;
            /**
             * Format: date-time
             * @description When the page stops taking payment.
             */
            expiresAt: string;
        };
        PayoutPage: {
            items: components["schemas"]["Payout"][];
            nextCursor: string | null;
        };
        /** @description Paying everyone's cut (#40): what the project holds, and where each cent goes by the terms everyone agreed. No money moves until everyone who works in the project approved the same statement version, by hand. */
        Payout: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** @description 1, 2, 3, … within the project. */
            number: number;
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /**
             * @description `proposed` while everyone who works in the project approves its statement; `declined` by one of them; `approved` once all of them approved the same version, when Troupe makes the transfers; `paying` while some of them are still to go; `paid` once every one went.
             * @enum {string}
             */
            status: "proposed" | "approved" | "paying" | "paid" | "declined";
            /** @description 1, then one more each time what the project holds or owes changed before the last approval: approvals start again with each. */
            statementVersion: number;
            statement: components["schemas"]["Statement"];
            /**
             * Format: uuid
             * @description The owner who proposed it; null when Troupe did at completion.
             */
            proposedBy: string | null;
            /** @description Who approved the current version, in the order they did. */
            approvals: components["schemas"]["PayoutApproval"][];
            /** @description Who has yet to approve the current version; empty once it was decided. */
            awaiting: string[];
            /** Format: uuid */
            declinedBy: string | null;
            /** @description Why it was declined, as they wrote it. */
            comment: string | null;
            /** @description One per member it pays, once approved. `held` while its member's payout account can't receive money yet: it goes once it can; `pending` until Troupe sends it; `sent`; `failed` when Stripe refused it, and Troupe tries again; `reversed` or `partially_reversed` once a refund took back all or part of it. */
            transfers: components["schemas"]["PayoutTransfer"][];
            /** Format: date-time */
            approvedAt: string | null;
            /** Format: date-time */
            declinedAt: string | null;
            /** Format: date-time */
            paidAt: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        PayoutApproval: {
            /** Format: uuid */
            userId: string;
            /** Format: date-time */
            at: string;
        };
        PayoutTransfer: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            userId: string;
            amountCents: number;
            /** @enum {string} */
            status: "held" | "pending" | "sent" | "failed" | "reversed" | "partially_reversed";
            /** Format: date-time */
            sentAt: string | null;
        };
        PayoutProposal: {
            /**
             * @description What it pays out in: the terms' currency if left out.
             * @enum {string}
             */
            currency?: "usd" | "cad" | "eur" | "gbp" | "aud";
        };
        PayoutApprovalInput: {
            /** @description The statement version you answer, as you read it: 409 `payout_statement_superseded` when it changed meanwhile, with the version to read again. */
            statementVersion: number;
        };
        PayoutDecline: {
            /** @description The statement version you answer, as you read it: 409 `payout_statement_superseded` when it changed meanwhile, with the version to read again. */
            statementVersion: number;
            /**
             * @description Why, for everyone in the project: 1 to 1000 characters.
             * @example My second part was approved after this was proposed: it isn't in the statement.
             */
            comment: string;
        };
        TransferPage: {
            items: components["schemas"]["Transfer"][];
            nextCursor: string | null;
        };
        /** @description Money Troupe sends you from a payout, to your payout account (#37). */
        Transfer: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            projectTitle: string;
            /** Format: uuid */
            payoutId: string;
            /** @description What it sends you, in cents. */
            amountCents: number;
            /** @description Of it, what repays you for costs you paid (#44). */
            costRepaidCents: number;
            /** @enum {string} */
            currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            /**
             * @description `held` while its member's payout account can't receive money yet: it goes once it can; `pending` until Troupe sends it; `sent`; `failed` when Stripe refused it, and Troupe tries again; `reversed` or `partially_reversed` once a refund took back all or part of it.
             * @enum {string}
             */
            status: "held" | "pending" | "sent" | "failed" | "reversed" | "partially_reversed";
            /** @description What a refund took back of it since it was sent. */
            reversedCents: number;
            /** Format: date-time */
            sentAt: string | null;
            /**
             * Format: date-time
             * @description When everyone approved the payout.
             */
            createdAt: string;
        };
        /** @description An ops task's details and checklist. */
        TaskOps: {
            /** Format: uuid */
            taskId: string;
            /**
             * @description The task's version, also sent as the ETag: send it back in If-Match to set the details.
             * @example 2
             */
            taskVersion: number;
            /**
             * @description What kind of errand it is.
             * @example venue
             * @enum {string|null}
             */
            category: "venue" | "vendor" | "travel" | "equipment" | "permits" | "other" | null;
            vendor: components["schemas"]["VendorContact"];
            /** @description What it may cost, in words. Information only: money moves through shared costs. */
            budgetNote: string | null;
            /**
             * Format: uuid
             * @description Who last set the details; null while nobody has.
             */
            updatedBy: string | null;
            /** Format: date-time */
            updatedAt: string | null;
            /** @description In order: at most 100 items. */
            checklist: components["schemas"]["ChecklistItem"][];
        };
        /** @description How to reach the vendor. Only members see it. */
        VendorContact: {
            /** @example The Old Mill */
            name: string | null;
            /** @description Lowercased. */
            email: string | null;
            /** @example +44 20 7946 0958 */
            phone: string | null;
            /** @description Their site or booking page: always https. */
            url: string | null;
        } | null;
        ChecklistItem: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** Format: uuid */
            taskId: string;
            /** @example Call three venues */
            text: string;
            done: boolean;
            /**
             * Format: uuid
             * @description Who checked it off: set exactly while it is done.
             */
            doneBy: string | null;
            /**
             * Format: date-time
             * @description When it was checked off.
             */
            doneAt: string | null;
            /**
             * Format: uuid
             * @description A current member, or nobody.
             */
            assigneeId: string | null;
            /**
             * @description Its place in the checklist: sort by rank, then by id, comparing them as plain byte strings (not by locale).
             * @example i
             */
            rank: string;
            /** Format: uuid */
            createdBy: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            /**
             * @description Also sent as the ETag: send it back in If-Match to change the item.
             * @example 1
             */
            version: number;
        };
        /** @description Replaces the details whole: null (or a blank) for any part that says nothing. */
        OpsDetails: {
            /**
             * @description What kind of errand it is.
             * @example venue
             * @enum {string|null}
             */
            category: "venue" | "vendor" | "travel" | "equipment" | "permits" | "other" | null;
            /** @description Details left out, null or blank are none. */
            vendor: {
                /** @description Up to 120 characters, on one line. */
                name?: string | null;
                /** @example bookings@oldmill.example */
                email?: string | null;
                /**
                 * @description Up to 40 characters: digits, spaces, + ( ) . - and an extension (`ext. 12`).
                 * @example +44 20 7946 0958
                 */
                phone?: string | null;
                /** @description An https link, up to 500 characters. */
                url?: string | null;
            } | null;
            /**
             * @description Up to 500 characters; line breaks are kept.
             * @example Up to £800, shared through costs.
             */
            budgetNote: string | null;
        };
        /** @description It goes last in the checklist, not yet done. */
        NewChecklistItem: {
            /**
             * @description Up to 200 characters, on one line.
             * @example Call three venues
             */
            text: string;
            /**
             * Format: uuid
             * @description A current member, or nobody.
             */
            assigneeId?: string | null;
        };
        /** @description Fields left out stay as they are. */
        ChecklistItemChanges: {
            /**
             * @description Up to 200 characters, on one line.
             * @example Call three venues
             */
            text?: string;
            /** @description Checking it off records who and when. Whoever the item is assigned to may change this on its own. */
            done?: boolean;
            /**
             * Format: uuid
             * @description A current member, or nobody.
             */
            assigneeId?: string | null;
        };
        ChecklistItemMove: {
            /**
             * Format: uuid
             * @description The item of the same checklist it goes after; null puts it first.
             */
            afterId: string | null;
        };
        ChannelList: {
            items: components["schemas"]["Channel"][];
        };
        Channel: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /**
             * @description `project`: the project's group chat. `task`: a task's thread. Every member sees both. `lane`: your private channel, for you and your own Claude Code; nobody else's lane is ever listed or readable.
             * @example project
             * @enum {string}
             */
            kind: "project" | "task" | "lane";
            /**
             * Format: uuid
             * @description The task whose thread it is.
             */
            taskId: string | null;
            /**
             * @description The task's title, to name its thread by.
             * @example Edit the trailer
             */
            taskTitle: string | null;
            /**
             * Format: uuid
             * @description Whose lane it is: always yours.
             */
            ownerId: string | null;
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When its latest message was posted; null while it has none.
             */
            lastMessageAt: string | null;
        };
        MessagePage: {
            items: components["schemas"]["Message"][];
            nextCursor: string | null;
        };
        Message: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            projectId: string;
            /** Format: uuid */
            channelId: string;
            author: components["schemas"]["Person"] & unknown;
            /**
             * @description Markdown; null once deleted. Render it as untrusted text.
             * @example **Cut 2** is up, @grace
             */
            body: string | null;
            /** @description The members it mentions by @handle, by user id, in the order they first appear: only members who see the channel. Empty once deleted. */
            mentions: string[];
            /** @description The files and links it carries, in the order attached; any deleted since are left out. Empty once deleted. */
            attachments: components["schemas"]["Asset"][];
            /**
             * @description How it was written: `web` in the app, `claude_code` by the author's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it was last edited.
             */
            editedAt: string | null;
            /**
             * Format: date-time
             * @description When it was deleted. A deleted message keeps its place in the conversation.
             */
            deletedAt: string | null;
            /**
             * Format: uuid
             * @description Who deleted it: its author, or an owner moderating.
             */
            deletedBy: string | null;
            /**
             * @description Also sent as the ETag: send it back in If-Match to edit the message.
             * @example 1
             */
            version: number;
        };
        NewMessage: {
            /**
             * @description Markdown, up to 4,000 characters. An @handle mentions the member it names if they see the channel (up to 20); inside code it is plain text. Blank is fine with `assetIds`, refused without.
             * @example Cut 2 is up, @grace
             */
            body: string;
            /** @description Ready files and links of the project to attach, up to 10. Any other id is 422 `message_invalid` (`asset_not_found`). */
            assetIds?: string[];
        };
        MessageText: {
            /**
             * @description Markdown, up to 4,000 characters. An @handle mentions the member it names if they see the channel (up to 20); inside code it is plain text. Blank is refused (422 `message_invalid`) unless the message carries files or links.
             * @example Cut 2 is up, @grace
             */
            body: string;
        };
        ReadState: {
            /** Format: uuid */
            channelId: string;
            /**
             * Format: uuid
             * @description The last message you have read there; null while you have read none.
             */
            lastReadMessageId: string | null;
            /**
             * Format: date-time
             * @description That message's time: everything up to it, by time and then id, is read.
             */
            lastReadMessageAt: string | null;
        };
        MarkRead: {
            /**
             * Format: uuid
             * @description Read up to this message of the channel (404 `message_not_found` if it is not one). Leave it out, or send no body, to read up to the channel's latest.
             */
            messageId?: string;
        };
        UnreadSummary: {
            /**
             * @description Messages after where you read, since you joined: not deleted, not typed by you.
             * @example 3
             */
            unread: number;
            /**
             * @description How many of those mention you.
             * @example 1
             */
            mentions: number;
            /** @description Each project you are in with anything unread, by id; none when all is read. */
            projects: components["schemas"]["ProjectUnread"][];
        };
        ProjectUnread: {
            /** Format: uuid */
            projectId: string;
            /**
             * @description Messages after where you read, since you joined: not deleted, not typed by you.
             * @example 3
             */
            unread: number;
            /**
             * @description How many of those mention you.
             * @example 1
             */
            mentions: number;
            /** @description The project's channel, your lane, then the task threads. */
            channels: components["schemas"]["ChannelUnread"][];
        };
        ChannelUnread: {
            /** Format: uuid */
            channelId: string;
            /** @enum {string} */
            kind: "project" | "task" | "lane";
            /**
             * Format: uuid
             * @description The task whose thread it is.
             */
            taskId: string | null;
            /**
             * @description Messages after where you read, since you joined: not deleted, not typed by you.
             * @example 3
             */
            unread: number;
            /**
             * @description How many of those mention you.
             * @example 1
             */
            mentions: number;
        };
        StreamTicket: {
            /** @description Shown once. Opens one stream. */
            ticket: string;
            /**
             * Format: date-time
             * @description Open the stream before this, 30 seconds from now.
             */
            expiresAt: string;
        };
        LinkRequest: {
            /**
             * @description An http or https address, up to 2,000 characters.
             * @example https://www.figma.com/file/abc
             */
            url: string;
            /** @description Up to 200 characters; its address (without `www.`) if left out. */
            title?: string | null;
        };
        AssetPage: {
            items: components["schemas"]["Asset"][];
            nextCursor: string | null;
        };
        AssetList: {
            items: components["schemas"]["Asset"][];
        };
        NotificationPage: {
            items: components["schemas"]["Notification"][];
            nextCursor: string | null;
        };
        Notification: components["schemas"]["InvitationReceivedNotification"] | components["schemas"]["InvitationSuggestedNotification"] | components["schemas"]["MentionedNotification"] | components["schemas"]["TaskAssignedNotification"] | components["schemas"]["TermsWaitingNotification"] | components["schemas"]["ApplicationReceivedNotification"] | components["schemas"]["ApplicationDeclinedNotification"] | components["schemas"]["ApplicationAcceptedNotification"] | components["schemas"]["ReleaseDayNotification"] | components["schemas"]["SubmissionApprovedNotification"] | components["schemas"]["ChangesRequestedNotification"] | components["schemas"]["ReconciliationMismatchNotification"] | components["schemas"]["PayoutAccountNeededNotification"] | components["schemas"]["CampaignEndedNotification"] | components["schemas"]["CancelRequestedNotification"] | components["schemas"]["ProjectCancelledNotification"] | components["schemas"]["ShipByWarningNotification"] | components["schemas"]["ContributionRequestedNotification"] | components["schemas"]["ContributionReminderNotification"] | components["schemas"]["CostReleaseHeldNotification"] | components["schemas"]["CostReceiptOverdueNotification"] | components["schemas"]["PayoutProposedNotification"] | components["schemas"]["PayoutHeldNotification"];
        /** @description An owner invited you to the project. Answer it among your invitations. */
        InvitationReceivedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "invitation_received";
            data: {
                /** Format: uuid */
                invitationId: string;
            };
        };
        /** @description To owners: a member suggested someone to invite. It is among the project's invitations, for an owner to send or withdraw. */
        InvitationSuggestedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "invitation_suggested";
            data: {
                /** Format: uuid */
                invitationId: string;
            };
        };
        /** @description Someone mentioned you in a message, or edited one to mention you. Its words stay in the channel, which shows them, or that it was deleted. */
        MentionedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "mentioned";
            data: {
                /** Format: uuid */
                channelId: string;
                /** Format: uuid */
                messageId: string;
                /** @enum {string} */
                channelKind: "project" | "task" | "lane";
                /**
                 * Format: uuid
                 * @description The task, for a task's thread.
                 */
                taskId: string | null;
            };
        };
        /** @description Someone gave you a task, or an item of its checklist. */
        TaskAssignedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "task_assigned";
            data: {
                /** Format: uuid */
                taskId: string;
                /** @description The task's title when you were given it. */
                title: string;
                /**
                 * Format: uuid
                 * @description The checklist item you were given, if it was an item of an ops task's.
                 */
                itemId: string | null;
                /** @description The item's text then. */
                itemText: string | null;
            };
        };
        /** @description Terms were proposed, and wait for you to accept them or propose others. */
        TermsWaitingNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "terms_waiting";
            data: {
                /** Format: uuid */
                proposalId: string;
                version: number;
            };
        };
        /** @description To owners: someone applied for one of the project's roles. The actor is who applied, by name only: the application, among the project's, shows them in full while it is open. */
        ApplicationReceivedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "application_received";
            data: {
                /** Format: uuid */
                applicationId: string;
                /** Format: uuid */
                roleId: string;
                /** @description The role's title then. */
                roleTitle: string | null;
            };
        };
        /** @description The project's owners declined your application. The actor is null: the project decided, and no owner is named. It is among your own applications, with the message they left you, if any. */
        ApplicationDeclinedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "application_declined";
            data: {
                /** Format: uuid */
                applicationId: string;
                /** Format: uuid */
                roleId: string;
                /** @description The role's title then. */
                roleTitle: string | null;
            };
        };
        /** @description The project's owners accepted your application (#94): you are joining the project. The actor is the owner who accepted you. Once the team agrees terms that include you, you see the plan and the work. */
        ApplicationAcceptedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "application_accepted";
            data: {
                /** Format: uuid */
                applicationId: string;
                /** Format: uuid */
                roleId: string;
                /** @description The role's title then. */
                roleTitle: string | null;
            };
        };
        /** @description It is the project's release day (#52), and you haven't marked your part as posted. The actor is null: Troupe reminds you, once, from 9:00 in the project's time zone. */
        ReleaseDayNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "release_day";
            data: {
                /**
                 * Format: date
                 * @description The release date, in the project's time zone.
                 * @example 2026-04-30
                 */
                releaseDate: string;
            };
        };
        /** @description The owners approved the work you handed in (#34): its task is done. The actor is the owner whose approval completed it; Troupe (`via: system`) when the approvals given met the rule once the owners or the review policy changed. */
        SubmissionApprovedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "submission_approved";
            data: {
                /** Format: uuid */
                submissionId: string;
                /** Format: uuid */
                taskId: string;
                /** @description The task's title when it was reviewed. */
                title: string;
                /** @description The revision reviewed. */
                revision: number;
            };
        };
        /** @description An owner asked for changes to the work you handed in (#34): its review says which. Hand in a new revision once you have made them. */
        ChangesRequestedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "changes_requested";
            data: {
                /** Format: uuid */
                submissionId: string;
                /** Format: uuid */
                taskId: string;
                /** @description The task's title when it was reviewed. */
                title: string;
                /** @description The revision reviewed. */
                revision: number;
            };
        };
        /** @description To owners: comparing the project's ledger with Stripe found differences it couldn't fix (#39). Its reconciliation lists them. No actor: Troupe compared them, daily or because an owner asked. */
        ReconciliationMismatchNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "reconciliation_mismatch";
            data: {
                /** Format: uuid */
                reconciliationId: string;
                /** @description How many differences it couldn't fix. */
                mismatches: number;
            };
        };
        /** @description The terms pay you, but your payout account (#37) isn't ready to be paid: set it up, or finish what Stripe asks for. No actor: Troupe reminds you. */
        PayoutAccountNeededNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "payout_account_needed";
            data: {
                /** @description The version of the agreement that pays you. */
                agreementVersion: number;
            };
        };
        /** @description To everyone who works in the project, those still joining aside: its campaign ended (#98). The actor is the owner who cancelled it; none when Troupe ended it at its deadline. */
        CampaignEndedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "campaign_ended";
            data: {
                /** Format: uuid */
                campaignId: string;
                /**
                 * @description `funded` once what it collected reached the goal, `failed` short of it, or `cancelled` by an owner before its deadline.
                 * @enum {string}
                 */
                outcome: "funded" | "failed" | "cancelled";
            };
        };
        /** @description To everyone who works in the project and has not approved, while the request is open: an owner asked to cancel the project and refund its backers (#99). The actor is that owner. */
        CancelRequestedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "cancel_requested";
            data: {
                /**
                 * Format: uuid
                 * @description The request, as its project shows it.
                 */
                requestId: string;
            };
        };
        /** @description To everyone who works in the project: it was cancelled, and every backer who paid is refunded, less the fee Stripe kept (#99). The actor is the last member to approve; none when Troupe cancelled it. */
        ProjectCancelledNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "project_cancelled";
            data: {
                /**
                 * Format: uuid
                 * @description The campaign whose backers are refunded.
                 */
                campaignId: string;
                /**
                 * @description `members` when everyone who works in it approved, or `ship_by_rule` when Troupe cancelled it 90 days after its release date.
                 * @enum {string}
                 */
                by: "members" | "ship_by_rule";
            };
        };
        /** @description To everyone who works in a funded project, 30 and 7 days before: unless it ships, Troupe cancels it and refunds its backers (#99). Completing the project, or agreeing a later release date, stops it. No actor: Troupe warns them. */
        ShipByWarningNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "ship_by_warning";
            data: {
                /**
                 * Format: date
                 * @description 90 days after the release date.
                 * @example 2026-04-30
                 */
                shipBy: string;
                /**
                 * Format: date
                 * @description The day Troupe cancels the project and refunds its backers, unless it ships.
                 * @example 2026-04-30
                 */
                cancelOn: string;
            };
        };
        /** @description To a member with a share of a cost everyone approved, but its buyer: Troupe asks them to pay it through Stripe (#43). No actor: Troupe asks them. */
        ContributionRequestedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "contribution_requested";
            data: {
                /** Format: uuid */
                costId: string;
                /**
                 * Format: uuid
                 * @description Your share, which you pay from the app.
                 */
                contributionId: string;
                /** @description What the cost is for. */
                purpose: string;
                /** @description Your share, in cents. */
                amountCents: number;
                /** @enum {string} */
                currency: "usd" | "cad" | "eur" | "gbp" | "aud";
                /**
                 * Format: date
                 * @description The cost's deadline, as the project's day.
                 * @example 2026-04-30
                 */
                payBy: string;
            };
        };
        /** @description To a member whose share of a cost is still unpaid: once a day in the project's time zone, from the day after Troupe asked until its deadline (#43). No actor: Troupe reminds them. */
        ContributionReminderNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "contribution_reminder";
            data: {
                /** Format: uuid */
                costId: string;
                /**
                 * Format: uuid
                 * @description Your share, which you pay from the app.
                 */
                contributionId: string;
                /** @description What the cost is for. */
                purpose: string;
                /** @description Your share, in cents. */
                amountCents: number;
                /** @enum {string} */
                currency: "usd" | "cad" | "eur" | "gbp" | "aud";
                /**
                 * Format: date
                 * @description The cost's deadline, as the project's day.
                 * @example 2026-04-30
                 */
                payBy: string;
            };
        };
        /** @description To a cost's buyer, once everyone paid their share: their payout account can't receive the money yet, so Troupe holds it (#44). No actor: Troupe holds it. */
        CostReleaseHeldNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "cost_release_held";
            data: {
                /** Format: uuid */
                costId: string;
                /** @description What the cost is for. */
                purpose: string;
                /** @description What members paid for it, in cents: the buyer receives it less Stripe's fees. */
                amountCents: number;
                /** @enum {string} */
                currency: "usd" | "cad" | "eur" | "gbp" | "aud";
                /**
                 * Format: date
                 * @description The project's day Troupe cancels the cost and gives the money back, unless your payout account can receive it by then.
                 * @example 2026-04-30
                 */
                holdUntil: string;
            };
        };
        /** @description To everyone who works in the project, once per cost: its buyer received the money two weeks ago and hasn't shown what they spent (#44). No actor: Troupe tells them. */
        CostReceiptOverdueNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "cost_receipt_overdue";
            data: {
                /** Format: uuid */
                costId: string;
                /** @description What the cost is for. */
                purpose: string;
                /**
                 * Format: uuid
                 * @description Who bought it, and got its money.
                 */
                buyerId: string;
            };
        };
        /** @description To everyone who works in a completed project: a payout's statement waits for their approval, by hand (#40), again with each new version. The actor is the owner who proposed it; none when Troupe did, as the project was completed, or restated it. */
        PayoutProposedNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "payout_proposed";
            data: {
                /** Format: uuid */
                payoutId: string;
                /** @description The payout: 1, 2, 3, … in the project. */
                number: number;
                /** @description The version of its statement that waits for your approval. */
                statementVersion: number;
                /** @description What the project holds to pay out, in cents of the payout currency. */
                heldCents: number;
                /** @enum {string} */
                currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            };
        };
        /** @description To a member whose transfer from an approved payout waits until their payout account can receive money (#40), and again two weeks on. No actor: Troupe holds it. */
        PayoutHeldNotification: {
            /** Format: uuid */
            id: string;
            /** @description The project it is about, by its title now. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            actor: components["schemas"]["Person"] & unknown;
            /**
             * @description How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by Troupe.
             * @enum {string}
             */
            via: "web" | "claude_code" | "system";
            /**
             * Format: date-time
             * @description When what it is about happened.
             */
            createdAt: string;
            /**
             * Format: date-time
             * @description When you read it; null while it is unread.
             */
            readAt: string | null;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "payout_held";
            data: {
                /** Format: uuid */
                payoutId: string;
                /** Format: uuid */
                transferId: string;
                /** @description What the transfer sends you, in cents. */
                amountCents: number;
                /** @enum {string} */
                currency: "usd" | "cad" | "eur" | "gbp" | "aud";
            };
        };
        NotificationCount: {
            /** @example 3 */
            count: number;
        };
        NotificationsRead: {
            /**
             * Format: uuid
             * @description The newest notification you have seen: it and older ones are marked read, and newer ones stay unread. All of them when left out.
             */
            notificationId?: string;
        };
        NotificationPreferences: {
            /** @description Every type, always in the same order. Each is on until you turn it off. */
            items: components["schemas"]["NotificationPreference"][];
        };
        NotificationPreference: {
            /** @enum {string} */
            type: "invitation_received" | "invitation_suggested" | "mentioned" | "task_assigned" | "terms_waiting" | "application_received" | "application_declined" | "application_accepted" | "release_day" | "submission_approved" | "changes_requested" | "reconciliation_mismatch" | "payout_account_needed" | "campaign_ended" | "cancel_requested" | "project_cancelled" | "ship_by_warning" | "contribution_requested" | "contribution_reminder" | "cost_release_held" | "cost_receipt_overdue" | "payout_proposed" | "payout_held";
            /** @description Whether it shows in the app. */
            inApp: boolean;
            /** @description Whether it is emailed, to your verified address. */
            email: boolean;
        };
        NotificationPreferencesChange: {
            /** @description The types to change, each once (422 `preferences_invalid`); the others stay as they are. */
            items: {
                /** @enum {string} */
                type: "invitation_received" | "invitation_suggested" | "mentioned" | "task_assigned" | "terms_waiting" | "application_received" | "application_declined" | "application_accepted" | "release_day" | "submission_approved" | "changes_requested" | "reconciliation_mismatch" | "payout_account_needed" | "campaign_ended" | "cancel_requested" | "project_cancelled" | "ship_by_warning" | "contribution_requested" | "contribution_reminder" | "cost_release_held" | "cost_receipt_overdue" | "payout_proposed" | "payout_held";
                /** @description Whether it shows in the app. */
                inApp: boolean;
                /** @description Whether it is emailed, to your verified address. */
                email: boolean;
            }[];
        };
        IssuedAgentToken: {
            token: components["schemas"]["AgentToken"];
            /** @description The whole token, `trp_` and 41 more characters, shown this once: Troupe keeps only a hash of it. Give it to Claude Code with `claude mcp add`. */
            secret: string;
        };
        /** @description A personal token with which your own Claude Code calls Troupe, at `/mcp`. */
        AgentToken: {
            /** Format: uuid */
            id: string;
            /** @example Studio MacBook */
            name: string;
            /**
             * @description How the token starts, to tell it apart. Never its secret.
             * @example trp_k7mq2xwd
             */
            prefix: string;
            /** @description The one project it reaches, by its title now; null when it reaches every project you are in. */
            project: {
                /** Format: uuid */
                id: string;
                title: string;
            } | null;
            /**
             * @description `expired` ones are listed until 30 days after, then deleted.
             * @enum {string}
             */
            status: "active" | "expired";
            /** Format: date-time */
            createdAt: string;
            /**
             * Format: date-time
             * @description When it stops working; null when it does not expire.
             */
            expiresAt: string | null;
            /**
             * Format: date-time
             * @description When your Claude Code last used it, to the minute; null before it has.
             */
            lastUsedAt: string | null;
        };
        NewAgentToken: {
            /**
             * @description What you call it, such as the computer it is for: 1 to 60 characters.
             * @example Studio MacBook
             */
            name: string;
            /**
             * Format: uuid
             * @description The one project it may reach, among yours (404 `project_not_found` for another). Left out, it reaches every project you are in, now and later.
             */
            projectId?: string | null;
            /**
             * @description Days until it stops working, 1 to 365. Left out, it does not expire.
             * @example 90
             */
            expiresInDays?: number | null;
        };
        AgentTokenList: {
            items: components["schemas"]["AgentToken"][];
        };
        AgentSessionPage: {
            items: components["schemas"]["AgentSession"][];
            nextCursor: string | null;
        };
        /** @description One person's own Claude Code on one task, from `start_work` to `finish_work`, as its calls to Troupe tell it. Only which tool and when: never what a call sent or got back. */
        AgentSession: {
            /** Format: uuid */
            id: string;
            person: components["schemas"]["Person"] & unknown;
            task: components["schemas"]["Task"];
            /**
             * @description `working` while its calls come; `idle` after 30 minutes without one, until its next call about the task; `finished` once its Claude Code calls `finish_work`.
             * @enum {string}
             */
            status: "working" | "idle" | "finished";
            /** Format: date-time */
            startedAt: string;
            /**
             * Format: date-time
             * @description When its latest tool call was made.
             */
            lastSeenAt: string;
            /** Format: date-time */
            finishedAt: string | null;
            /** @description The tool calls it made. */
            toolCallCount: number;
            /**
             * @description The Troupe tool its latest call was to.
             * @example post_update
             */
            lastTool: string;
        };
        ClaudeCodeConnection: {
            /**
             * @description `claude mcp add`, adding Troupe's MCP server as `troupe` for every folder on the computer, with a new token: paste it in a terminal once. It holds the token, so it is in this response only, and Troupe keeps only the token's hash.
             * @example claude mcp add --transport http troupe https://api.troupe.example/mcp --scope user --header "Authorization: Bearer trp_…"
             */
            command: string;
            /**
             * Format: uuid
             * @description Its token, as `GET /api/v1/me/tokens` lists it: revoking it there disconnects this Claude Code.
             */
            tokenId: string;
        };
        NewClaudeCodeConnection: {
            /**
             * @description What to call its token, such as the computer it is for: 1 to 60 characters. Left out, "Claude Code".
             * @example Studio MacBook
             */
            name?: string;
            /**
             * Format: uuid
             * @description The one project it may reach, among yours (404 `project_not_found` for another). Left out, it reaches every project you are in, now and later.
             */
            projectId?: string | null;
            /**
             * @description Days until it stops working, 1 to 365. Left out, it does not expire.
             * @example 90
             */
            expiresInDays?: number | null;
        };
        ClaudeCodeTaskCommand: {
            /** Format: uuid */
            taskId: string;
            /** @example T-12 */
            ref: string;
            /**
             * @description What to ask Claude Code, in a session already open.
             * @example Work on Troupe task T-12: Cut the trailer
             */
            prompt: string;
            /**
             * @description The same as a command that opens a session: paste it in a terminal in the folder with the task's files. The title keeps only what means itself in any shell.
             * @example claude "Work on Troupe task T-12: Cut the trailer"
             */
            command: string;
        };
        Mailbox: {
            emails: components["schemas"]["MailboxEmail"][];
        };
        /** @description An email Troupe queued, with its content while it is kept. */
        MailboxEmail: {
            /** Format: uuid */
            id: string;
            /** @example invitation */
            template: string;
            /** @enum {string} */
            source: "app" | "public_form";
            /** @enum {string} */
            status: "queued" | "sent" | "skipped" | "failed";
            /** @example ada@example.com */
            to: string | null;
            subject: string | null;
            text: string | null;
            html: string | null;
            /** @example console */
            provider: string | null;
            providerMessageId: string | null;
            error: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            finishedAt: string | null;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
