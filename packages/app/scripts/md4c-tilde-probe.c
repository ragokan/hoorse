
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "md4c.h"
static int strike_depth=0;
static void esc(const MD_CHAR* t, MD_SIZE n){
  putchar('|'); printf("%d:", strike_depth>0?1:0);
  for(MD_SIZE i=0;i<n;i++){ unsigned char c=(unsigned char)t[i];
    if(c=='\\') printf("\\\\"); else if(c=='\n') printf("\\n"); else if(c=='|') printf("\\u007c"); else putchar(c); }
}
static int enter_block(MD_BLOCKTYPE t, void* d, void* s){ printf("[B%d]",(int)t); return 0; }
static int leave_block(MD_BLOCKTYPE t, void* d, void* s){ printf("[/B%d]",(int)t); return 0; }
static int enter_span(MD_SPANTYPE type, void* d, void* s){
  if(type==MD_SPAN_DEL){ strike_depth++; printf("[S+]"); }
  else if(type==MD_SPAN_A){ const MD_SPAN_A_DETAIL* a=(const MD_SPAN_A_DETAIL*)d; printf("[L%s:", (a&&a->is_autolink)?"@":""); if(a&&a->href.text) fwrite(a->href.text,1,a->href.size,stdout); printf("]"); }
  else if(type==MD_SPAN_CODE){ printf("[C]"); }
  else if(type==MD_SPAN_IMG){ const MD_SPAN_IMG_DETAIL* a=(const MD_SPAN_IMG_DETAIL*)d; printf("[I:"); if(a&&a->src.text) fwrite(a->src.text,1,a->src.size,stdout); printf("]"); }
  return 0; }
static int leave_span(MD_SPANTYPE type, void* d, void* s){
  if(type==MD_SPAN_DEL){ strike_depth--; printf("[S-]"); }
  else if(type==MD_SPAN_A) printf("[/L]");
  else if(type==MD_SPAN_CODE) printf("[/C]");
  else if(type==MD_SPAN_IMG) printf("[/I]");
  return 0; }
static int text_cb(MD_TEXTTYPE type, const MD_CHAR* t, MD_SIZE n, void* d){ esc(t,n); if(type==MD_TEXT_BR||type==MD_TEXT_SOFTBR) printf("[BR]"); return 0; }
static void err(const MD_CHAR* m, int line, int off, void* e){}
int main(void){
  size_t cap=1<<16, len=0; char* buf=malloc(cap);
  size_t r; while((r=fread(buf+len,1,cap-len,stdin))>0){ len+=r; if(len>=cap){cap*=2; buf=realloc(buf,cap);} }
  unsigned flags = MD_FLAG_NOHTMLSPANS | MD_FLAG_SPOILERS | MD_FLAG_TABLES | MD_FLAG_STRIKETHROUGH | MD_FLAG_TASKLISTS | MD_FLAG_HARD_SOFT_BREAKS | MD_FLAG_ADMONITIONS | MD_FLAG_PERMISSIVEAUTOLINKS;
  MD_PARSER p; memset(&p,0,sizeof(p)); p.abi_version=0; p.flags=flags;
  p.enter_block=enter_block; p.leave_block=leave_block; p.enter_span=enter_span; p.leave_span=leave_span; p.text=text_cb; p.debug_log=NULL; p.syntax=NULL;
  int rc = md_parse(buf, (MD_SIZE)len, &p, NULL);
  printf("\nRC=%d\n", rc);
  return 0;
}
