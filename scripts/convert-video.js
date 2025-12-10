// scripts/convert-video.js
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const videoPath = process.env.VIDEO_PATH;
const courseId = process.env.COURSE_ID;
const lessonOrder = process.env.LESSON_ORDER;

async function convertToHLS() {
  console.log('Starting HLS conversion...');
  console.log(`Video Path: ${videoPath}`);
  console.log(`Course ID: ${courseId}`);
  console.log(`Lesson Order: ${lessonOrder}`);

  try {
    // Create temp directory
    const tempDir = './temp';
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const inputFile = path.join(tempDir, 'input.mp4');
    const outputDir = path.join(tempDir, 'output');
    
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    // 1. Download video from Supabase
    console.log('Downloading video from Supabase...');
    const { data: videoData, error: downloadError } = await supabase.storage
      .from('course-videos')
      .download(videoPath);

    if (downloadError) {
      throw new Error(`Download failed: ${downloadError.message}`);
    }

    // Save to file
    const arrayBuffer = await videoData.arrayBuffer();
    fs.writeFileSync(inputFile, Buffer.from(arrayBuffer));
    const fileSizeMB = (fs.statSync(inputFile).size / 1024 / 1024).toFixed(2);
    console.log(`Video downloaded: ${fileSizeMB} MB`);

    // 2. Convert to HLS using FFmpeg
    console.log('Converting to HLS with FFmpeg...');
    const outputPlaylist = path.join(outputDir, 'playlist.m3u8');
    const segmentPattern = path.join(outputDir, 'segment%03d.ts');

    // FFmpeg command - creates HLS with 10-second segments
    const ffmpegCommand = `ffmpeg -i "${inputFile}" \
      -codec: copy \
      -start_number 0 \
      -hls_time 10 \
      -hls_list_size 0 \
      -hls_segment_filename "${segmentPattern}" \
      -f hls \
      "${outputPlaylist}"`;

    console.log('Running FFmpeg...');
    execSync(ffmpegCommand, { stdio: 'inherit' });
    console.log('FFmpeg conversion complete!');

    // 3. Upload HLS files to Supabase
    console.log('Uploading HLS files to Supabase...');
    const hlsFolder = `${courseId}/lesson-${lessonOrder}-hls`;
    const files = fs.readdirSync(outputDir);

    let uploadCount = 0;
    for (const file of files) {
      const filePath = path.join(outputDir, file);
      const fileContent = fs.readFileSync(filePath);
      const contentType = file.endsWith('.m3u8') 
        ? 'application/x-mpegURL' 
        : 'video/MP2T';

      const { error: uploadError } = await supabase.storage
        .from('course-videos')
        .upload(`${hlsFolder}/${file}`, fileContent, {
          cacheControl: '3600',
          upsert: true,
          contentType,
        });

      if (uploadError) {
        console.error(`Failed to upload ${file}:`, uploadError.message);
        throw uploadError;
      }

      uploadCount++;
      console.log(`Uploaded ${uploadCount}/${files.length}: ${file}`);
    }

    // 4. Get public URL
    const { data: urlData } = supabase.storage
      .from('course-videos')
      .getPublicUrl(`${hlsFolder}/playlist.m3u8`);

    console.log('HLS conversion complete!');
    console.log(`Playlist URL: ${urlData.publicUrl}`);
    console.log(`Total segments: ${files.length - 1}`);

    // 5. Update lesson in database
    const { error: updateError } = await supabase
      .from('lessons')
      .update({
        video_url: urlData.publicUrl,
        hls_folder: hlsFolder,
        processing_status: 'completed',
      })
      .eq('course_id', courseId)
      .eq('order', lessonOrder);

    if (updateError) {
      console.error('Failed to update lesson:', updateError);
    }

    // 6. Clean up temp files
    console.log('Cleaning up...');
    fs.rmSync(tempDir, { recursive: true, force: true });

    // 7. Optionally delete original video to save space
    // await supabase.storage.from('course-videos').remove([videoPath]);

    console.log('✅ All done!');
    process.exit(0);

  } catch (error) {
    console.error('❌ Conversion failed:', error.message);
    
    // Update lesson status to failed
    await supabase
      .from('lessons')
      .update({
        processing_status: 'failed',
        error_message: error.message,
      })
      .eq('course_id', courseId)
      .eq('order', lessonOrder);

    process.exit(1);
  }
}

convertToHLS();