function startStory() {
  const item=id=>document.getElementById(id)
  const read=(second,focus=true)=>{
    item('firstPage').setAttribute('aria-current',String(!second))
    item('otherPage').setAttribute('aria-current',String(second))
    item('firstStory').hidden=second
    item('secondStory').hidden=!second
    if(focus) item(second?'otherName':'sampleName').focus()
  }
  function begin(focus) {
    item('trial').hidden=false
    item('nextNote').hidden=item('otherPage').hidden=true
    item('later').hidden=false
    read(false,focus)
  }
  item('later').onclick=()=>{
    item('nextNote').hidden=item('otherPage').hidden=false
    item('later').hidden=true
    item('laterDate').focus()
  }
  item('nextStory').onclick=item('otherPage').onclick=()=>read(true)
  item('lastStory').onclick=item('firstPage').onclick=()=>read(false)
  item('rewind').onclick=()=>begin(true)
  begin(false)
}
