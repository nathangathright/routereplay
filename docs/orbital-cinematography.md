# Showing the scale of a journey

Keep the existing camera, orientation, timing and zoom. The pullback lets viewers see how far the plane has traveled against familiar coastlines and the full route. Preserve that frame of reference as the lighting and surface detail improve.

## First experiment

Render the same Wellington departure twice on the current build. Lock the camera, time, weather, exposure and overlays. In the second version, use the existing weather field and wind in [Clouds.tsx](../src/app/render/Clouds.tsx) to estimate how much sunlight nearby cloud tops block. Start with a few samples toward the sun. Look for bright ridges and shaded hollows in the overhead view. Keep cloud coverage fixed so the comparison isolates lighting.

Review the moving shot for flicker and check whether the aircraft, trail and coastline are as easy to pick out as before. Repeat on a long flight through the full pullback. Fade fine shading as the globe recedes so large landforms and the route dominate the overview. Only consider a full cloud volume if this test leaves a visible problem.

## What the reference suggests

[Apple’s space Aerials](https://www.apple.com/newsroom/2018/06/highlights-from-wwdc-2018/) include photography by astronauts aboard the ISS. Three NASA photographs give us separate targets for the same renderer.

- [Southern Africa](https://science.nasa.gov/earth/earth-observatory/lighting-the-night-in-southern-africa-153680/) — look at how gaps in clouds reveal connected settlements and how the distant geography compresses. Use this to judge depth.
- [Eastern Pacific](https://science.nasa.gov/earth/earth-observatory/nighttime-over-the-eastern-pacific-154648/) — the ocean stays dark. Cloud texture and thin layers of airglow carry a frame with very little ground detail. Use this to judge black levels and the horizon.
- [Aurora, Meet Airglow](https://science.nasa.gov/earth/earth-observatory/aurora-meet-airglow-147122/) — blue twilight, airglow and aurora occupy different parts of the image. Use this to judge color separation. Reserve aurora for a later experiment with appropriate geographic and temporal data.

The saved walkthrough shows a convincing globe beside chat. In the Wellington departure the plane is seen against a broad field of pale clouds, with little indication of their height. That recording is historical. Capture the current build before grading a change.

## Further experiments with the same camera

1. **If the night view loses geographic detail**, tune the balance between moonlit terrain, cloud cover and city lights. Keep dark water distinct from land. Check that bright cities don't swallow the trail or airport labels.
2. **Where the globe edge is already visible**, test a faint night airglow layer that brightens along longer paths through the emitting air. Keep the existing atmosphere as the baseline. Avoid a uniform outline that competes with the route.
3. **If the coast blurs**, stream a small set of daylight tiles along the visible corridor. The current 8,192-wide map gives about 4.9 km per equatorial texel. A 1,500 km view spans only about 307 texels there. The cached 21,600-wide monthly source raises that to about 809. Test one month and one coastline with matching water and relief detail before expanding coverage.
4. **If highlights flatten**, compare the existing Reinhard curve against a softer highlight roll-off on clouds and ocean glint. Preserve the inverse transform for display colors in [toneMap.ts](../src/app/render/toneMap.ts). Keep labels out of optical effects. Judge city lights at playback speed for shimmer.

## Decision criteria

Compare identical frames at departure, maximum pullback and arrival, plus full-speed playback. Include a short coastal hop and a transcontinental flight. After one viewing, can someone identify the endpoints, trace the direction of travel and tell how much ground the journey covered? Reject changes that make any of those harder.

Review landscape and portrait on desktop and a real phone. Record frame time at the 95th percentile, first-frame transfer and export time against the baseline. Check a direct seek against continuous playback at the same frame. Test one rendering change at a time and keep the low tier and first-load assets unchanged during the experiment.
