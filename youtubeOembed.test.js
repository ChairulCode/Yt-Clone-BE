const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  enrichVideosFromOembed,
  getImageDimensions,
  loadVerifiedThumbnail,
} = require("./youtubeOembed");

function pngHeader(width, height) {
  const image = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  return image;
}

test("oEmbed metadata keeps only a loaded, identified original thumbnail", async () => {
  const video = {
    id: 8,
    youtube_video_id: "abc123",
    title: "Video title",
    thumbnail: "https://img.youtube.com/vi/abc123/hqdefault.jpg",
  };
  const request = async (url, config) => {
    if (url === "https://www.youtube.com/oembed") {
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
    }

    return {
      status: 200,
      headers: { "content-type": "image/png" },
      data: pngHeader(480, 360),
    };
  };

  const [enriched] = await enrichVideosFromOembed([video], request);
  assert.equal(enriched.title, video.title);
  assert.equal(enriched.channel_name, "Actual Channel");
  assert.equal(enriched.channel_url, "https://www.youtube.com/@actual-channel");
  assert.equal(enriched.thumbnail, "https://i.ytimg.com/vi/abc123/hqdefault.jpg");
});

test("unavailable YouTube videos are omitted instead of reusing the database placeholder", async () => {
  const videos = [
    {
      id: 1,
      youtube_video_id: "deleted123",
      title: "Deleted",
      thumbnail: "https://img.youtube.com/vi/deleted123/hqdefault.jpg",
    },
    { id: 2, title: "Local video", thumbnail: "https://example.test/local.jpg" },
  ];
  const request = async () => {
    throw new Error("YouTube returned 404");
  };

  const enriched = await enrichVideosFromOembed(videos, request);
  assert.deepEqual(enriched, [videos[1]]);
});

test("a gray low-resolution HQ placeholder is not accepted as a real thumbnail", async () => {
  const thumbnail = await loadVerifiedThumbnail(
    "abc123",
    [
      "https://i.ytimg.com/vi/abc123/hqdefault.jpg",
      "https://i.ytimg.com/vi/abc123/mqdefault.jpg",
    ],
    async () => ({
      status: 200,
      headers: { "content-type": "image/png" },
      data: pngHeader(120, 90),
    })
  );

  assert.equal(thumbnail, null);
});

test("image identification reads common thumbnail dimensions and rejects unknown data", () => {
  assert.deepEqual(getImageDimensions(pngHeader(480, 360)), {
    width: 480,
    height: 360,
  });
  assert.equal(getImageDimensions(Buffer.from("not an image")), null);
});
