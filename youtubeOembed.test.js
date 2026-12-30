const assert = require("node:assert/strict");
const { test } = require("node:test");
const { enrichVideosFromOembed } = require("./youtubeOembed");

test("oEmbed metadata fills missing real channel details without replacing unrelated video data", async () => {
  const video = {
    id: 8,
    youtube_video_id: "abc123",
    title: "Video title",
    thumbnail: "",
  };
  const request = async (url, config) => {
    assert.equal(url, "https://www.youtube.com/oembed");
    assert.equal(
      config.params.url,
      "https://www.youtube.com/watch?v=abc123"
    );
    return {
      data: {
        author_name: "Actual Channel",
        author_url: "https://www.youtube.com/@actual-channel",
        thumbnail_url: "https://i.ytimg.com/vi/abc123/hqdefault.jpg",
      },
    };
  };

  const [enriched] = await enrichVideosFromOembed([video], request);
  assert.equal(enriched.title, video.title);
  assert.equal(enriched.channel_name, "Actual Channel");
  assert.equal(enriched.channel_url, "https://www.youtube.com/@actual-channel");
  assert.equal(enriched.thumbnail, "https://i.ytimg.com/vi/abc123/hqdefault.jpg");
});

test("oEmbed failure or unavailable video metadata preserves the original video", async () => {
  const videos = [
    { id: 1, title: "No provider ID" },
    { id: 2, youtube_video_id: "deleted", title: "Unavailable" },
  ];
  const enriched = await enrichVideosFromOembed(videos, async () => {
    throw new Error("unavailable");
  });

  assert.deepEqual(enriched, videos);
});
