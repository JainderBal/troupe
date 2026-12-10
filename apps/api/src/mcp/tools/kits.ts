import { z } from 'zod';
import {
  type FilledText,
  MAX_KIT_TEXT_LENGTH,
  MAX_RELEASE_POST_URL_LENGTH,
} from '../../domain/kits.js';
import type { KitView } from '../../services/kits.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

const projectInput = {
  projectId: z.uuid().describe('The project, by its id from list_projects.'),
};

/** One of the member's texts: ready to post, as written, and whether it is their own. */
function textSummary({ text, written, own }: FilledText) {
  return { text: untrusted(text), written: untrusted(written), own };
}

/**
 * The member's own kit, as tools show it. The texts and the keyword, which the owners or the
 * member wrote, and the link they posted at, come marked.
 */
function kitSummary(projectId: string, { kit, counts, releaseDate }: KitView) {
  return {
    projectId,
    link: kit.link,
    pageStatus: kit.pageStatus,
    autoDmKeyword: untrusted(kit.autoDmKeyword),
    texts: {
      dmText: textSummary(kit.texts.dmText),
      pitchCaption: textSummary(kit.texts.pitchCaption),
      releaseCaption: textSummary(kit.texts.releaseCaption),
    },
    counts,
    releaseDate,
    releasePostUrl: untrusted(kit.releasePostUrl),
    releasePostedAt: kit.releasePostedAt?.toISOString() ?? null,
    via: kit.via,
    updatedAt: kit.updatedAt?.toISOString() ?? null,
  };
}

const ownText = (what: string) =>
  z
    .string()
    .nullable()
    .optional()
    .describe(
      `Your ${what}, at most ${String(MAX_KIT_TEXT_LENGTH)} characters, with {link} where your ` +
        "link goes; null or empty to go back to the template's.",
    );

/** Each member's own pitch and release kit (#52), for them and their own Claude Code. */
export function kitTools({ kits }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'get_my_kit',
      title: 'Read your pitch and release kit',
      description:
        "Reads the person's own kit for a project, which they use to bring people to it and to " +
        'release their part: their own link to its page (with their referral code), the AutoDM ' +
        'keyword, and their DM text, pitch caption and release caption. Each text comes ready ' +
        'to post with their link in it (`text`), and as written with {link} where the link ' +
        'goes (`written`); `own` says whether they wrote it or it is the template the owners ' +
        'wrote. It also says how many visits and applications their link brought, the release ' +
        'date when everyone posts their part, and where they posted theirs. Troupe never ' +
        'posts or sends a DM: the person does.',
      input: z.object(projectInput).strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        return kitSummary(projectId, await kits.get(actor, projectId));
      },
    }),
    defineTool({
      name: 'update_my_kit',
      title: 'Rewrite your kit',
      description:
        "Rewrites the person's own texts in their kit for a project: the DM text, the pitch " +
        'caption or the release caption. Write them with {link} where their link goes, as ' +
        "get_my_kit's `written` shows, and Troupe fills it in. Only the texts given change, " +
        "and only the person's own kit. Show them the words: they post them themselves.",
      input: z
        .object({
          ...projectInput,
          dmText: ownText('DM text, sent to people who ask'),
          pitchCaption: ownText('caption for the post that pitches the project'),
          releaseCaption: ownText('caption for the post of your part on release day'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { projectId, ...texts }) {
        return kitSummary(projectId, await kits.updateMine(actor, projectId, texts));
      },
    }),
    defineTool({
      name: 'mark_release_posted',
      title: 'Mark your part posted',
      description:
        "Marks the person's part of a project as posted on release day, at the https link of " +
        'their post, once they have posted it themselves. Everyone in the project sees the ' +
        'link, which Troupe never opens. Marking it again moves the link.',
      input: z
        .object({
          ...projectInput,
          url: z
            .string()
            .min(1)
            .describe(
              `The https link to the post, at most ${String(MAX_RELEASE_POST_URL_LENGTH)} characters.`,
            ),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { projectId, url }) {
        return kitSummary(projectId, await kits.markReleasePosted(actor, projectId, url));
      },
    }),
  ];
}
