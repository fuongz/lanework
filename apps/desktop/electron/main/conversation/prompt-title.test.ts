// Run with `bun test ./electron/main/conversation/prompt-title.test.ts`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  imageAttachmentsTitle,
  withoutAttachmentPlaceholders,
} from "../../../shared/conversation";

describe("withoutAttachmentPlaceholders", () => {
  test("strips matching attachment placeholders from a prompt title", () => {
    assert.equal(
      withoutAttachmentPlaceholders(
        "What color is this image? Answer in one word. [red.png]",
        [{ name: "red.png", mediaType: "image/png" }],
      ),
      "What color is this image? Answer in one word.",
    );
    assert.equal(
      withoutAttachmentPlaceholders("[red.png] What color is this?", [
        { name: "red.png", mediaType: "image/png" },
      ]),
      "What color is this?",
    );
  });

  test("strips an image filename placeholder when only generic image metadata exists", () => {
    assert.equal(
      withoutAttachmentPlaceholders("Check [shot.jpg] please", [
        { name: "Image #1", mediaType: "image/jpeg" },
      ]),
      "Check please",
    );
  });

  test("keeps unrelated brackets and markdown links untouched", () => {
    assert.equal(
      withoutAttachmentPlaceholders(
        "[WIP] see [red.png](https://example.com) [red.png]",
        [{ name: "red.png", mediaType: "image/png" }],
      ),
      "[WIP] see [red.png](https://example.com)",
    );
    assert.equal(
      withoutAttachmentPlaceholders("[WIP] fix login", []),
      "[WIP] fix login",
    );
  });

  test("returns empty string for an image-only prompt", () => {
    assert.equal(
      withoutAttachmentPlaceholders("[red.png]", [
        { name: "red.png", mediaType: "image/png" },
      ]),
      "",
    );
  });
});

describe("imageAttachmentsTitle", () => {
  test("names single and multiple image-only prompts", () => {
    assert.equal(imageAttachmentsTitle(0), "");
    assert.equal(imageAttachmentsTitle(1), "Image");
    assert.equal(imageAttachmentsTitle(2), "2 images");
  });
});
