// Chỉ tiến trình vận hành quản lý tệp này. API không nhận đường dẫn hay chế độ từ người dùng.
// open cho phép soạn, manual dừng nhập AI, hold dừng cả tạo và phát quy tắc mới.
// Lỗi cấu hình tạm dừng ghi mới, không cản đọc, lưu nháp của học viên hoặc nộp phiếu đã giao.
import {readFileSync} from 'node:fs';

function mode(){
  const path=process.env.LEARNING_SELECTION_POLICY_FILE;
  if(path===undefined)return 'open';
  if(!path)return 'hold';
  try{
    const value=readFileSync(path,'utf8').trim();
    return ['open','manual'].includes(value)?value:'hold';
  }catch{return 'hold';}
}
export function selectionWritesPaused(){
  return process.env.LEARNING_SELECTION_WRITES_DISABLED==='1'||mode()==='hold';
}
export function aiImportPaused(){
  return process.env.LEARNING_AI_IMPORT_PAUSED==='1'||mode()!=='open';
}
