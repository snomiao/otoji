// Keep real delivery timings separate from isolated recognition tests. A transient
// target ID joins the capture, write and optional polish signals in any order.
(() => {
  'use strict'
  const TTL = 120000
  const median = values => {
    const sorted = values.slice().sort((a,b)=>a-b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid])/2
  }
  const ms = n => Math.round(n) + ' ms'

  const reference='明天上午九点，林小雨在上海测试 Otoji 语音识别。'
  const normalize=s=>Array.from(s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,''))
  // Character accuracy, with substitutions, insertions and deletions counting equally.
  // Only fold number forms in the benchmark's known numeric contexts.
  function numbers(text) {
    const digit=c=>'零一二三四五六七八九'.indexOf(c)
    return text.normalize('NFKC')
      .replace(/[零一二三四五六七八九]{3,}/g,n=>Array.from(n,digit).join(''))
      .replace(/[一二三四五六七八九]?十[一二三四五六七八九]?(?=元|点|點)/g,n=>{
        const [t,u]=n.split('十')
        return String((t?digit(t):1)*10+(u?digit(u):0))
      })
      .replace(/[零一二三四五六七八九](?=元|点|點)/g,digit)
  }
  function accuracy(text,reference) {
    const a=normalize(reference), b=normalize(text.slice(0,512))
    let prev=Array.from({length:a.length+1},(_,i)=>i)
    for (const [j,c] of b.entries()) {
      const next=[j+1]
      for (let i=0;i<a.length;i++) next.push(Math.min(prev[i+1]+1,next[i]+1,prev[i]+Number(c!==a[i])))
      prev=next
    }
    return Math.max(0,1-prev[a.length]/a.length)
  }
  // OpenCC TSCharacters.txt via opencc-python-reimplemented 0.1.7.
  // Keep only unambiguous one-character mappings. Never change delivered text.
  let simplified
  function foldChinese(text){
    if(!simplified){
      const chars=Array.from('㑮𫝈㑯㑔㑳㑇㑶㐹㒓𠉂㓄𪠟㓨刾㔋𪟎㖮𪠵㗲𠵾㗿𪡛㘉𠰱㘓𪢌㘔𫬐㘚㘎㛝𫝦㜄㚯㜏㛣㜐𫝧㜗𡞋㜢𡞱㜷𡝠㞞𪨊㟺𪩇㠏㟆㠣𫵷㢗𪪑㢝𢋈㥮㤘㦎𢛯㦛𢗓㦞𪫷㨻𪮃㩋𪮋㩜㨫㩳㧐㩵擜㪎𪯋㯤𣘐㰙𣗙㵗𣳆㵾𪷍㶆𫞛㷍𤆢㷿𤈷㸇𤎺㹽𫞣㺏𤠋㺜𪺻㻶𪼋㿖𪽮㿗𤻊㿧𤽯䀉𥁢䀹𥅴䁪𥇢䁻䀥䂎𥎝䃮鿎䅐𫀨䅳𫀬䆉𫁂䉑𫁲䉙𥬀䉬𫂈䉲𥮜䉶𫁷䊭𥺅䊷䌶䊺𫄚䋃𫄜䋔𫄞䋙䌺䋚䌻䋦𫄩䋹䌿䋻䌾䋼𫄮䋿𦈓䌈𦈖䌋𦈘䌖𦈜䌝𦈟䌟𦈞䌥𦈠䌰𦈙䍤𫅅䍦䍠䍽𦍠䎙𫅭䎱䎬䓣𬜯䕤𫟕䕳𦰴䖅𫟑䗅𫊪䗿𧉞䙔𫋲䙡䙌䙱𧜭䚩𫌯䛄𫍠䛳𫍫䜀䜧䜖𫟢䝭𫎧䝻𧹕䝼䞍䞈𧹑䞋𫎪䞓𫎭䟃𫎺䟆𫎳䟐𫎱䠆𫏃䠱𨅛䡐𫟤䡩𫟥䡵𫟦䢨𨑹䤤𫟺䥄𫠀䥇䦂䥑鿏䥕𬭯䥗𫔋䥩𨱖䥯𫔆䥱䥾䦘𨸄䦛䦶䦟䦷䦯𫔵䦳𨷿䧢𨸟䪊𫖅䪏𩏼䪗𩐀䪘𩏿䪴𫖫䪾𫖬䫀𫖱䫂𫖰䫟𫖲䫴𩖗䫶𫖺䫻𫗇䫾𫠈䬓𫗊䬘𩙮䬝𩙯䬞𩙧䬧𫗟䭀𩠇䭃𩠈䭑𫗱䭔𫗰䭿𩧭䮄𫠊䮝𩧰䮞𩨁䮠𩧿䮫𩨇䮰𫘮䮳𩨏䮾𩧪䯀䯅䯤𩩈䰾鲃䱀𫚐䱁𫚏䱙𩾈䱧𫚠䱬𩾊䱰𩾋䱷䲣䱸𫠑䱽䲝䲁鳚䲅𫚜䲖𩾂䲘鳤䲰𪉂䳜𫛬䳢𫛰䳤𫛮䳧𫛺䳫𫛼䴉鹮䴋𫜅䴬𪎈䴱𫜒䴴𪎋䴽𫜔䵳𪑅䵴𫜙䶕𫜨䶲𫜳丟丢並并亂乱亙亘亞亚佇伫佈布佔占併并來来侖仑侶侣侷局俁俣係系俓𠇹俔伣俠侠俥伡俬私倀伥倆俩倈俫倉仓個个們们倖幸倫伦倲㑈偉伟偑㐽側侧偵侦偽伪傌㐷傑杰傖伧傘伞備备傢家傭佣傯偬傳传傴伛債债傷伤傾倾僂偻僅仅僉佥僑侨僕仆僞伪僤𫢸僥侥僨偾僱雇價价儀仪儁俊儂侬億亿儈侩儉俭儎傤儐傧儔俦儕侪償偿儣𠆲優优儭𠋆儲储儷俪儸㑩儺傩儻傥儼俨兇凶兌兑兒儿兗兖內内兩两冊册冑胄冪幂凈净凍冻凙𪞝凜凛凱凯別别刪删剄刭則则剎刹剗刬剛刚剝剥剮剐剴剀創创剷铲剾𠛅劇剧劉刘劊刽劌刿劍剑劏㓥劑剂劚㔉勁劲勑𠡠動动務务勛勋勝胜勞劳勢势勣𪟝勩勚勱劢勳勋勵励勸劝勻匀匭匦匯汇匱匮區区協协卹恤卻却卽即厙厍厠厕厤历厭厌厲厉厴厣參参叄叁叢丛吒咤吳吴吶呐呂吕咼呙員员哯𠯟唄呗唓𪠳唸念問问啓启啞哑啟启啢唡喎㖞喚唤喪丧喫吃喬乔單单喲哟嗆呛嗇啬嗊唝嗎吗嗚呜嗩唢嗰𠮶嗶哔嗹𪡏嘆叹嘍喽嘓啯嘔呕嘖啧嘗尝嘜唛嘩哗嘪𪡃嘮唠嘯啸嘰叽嘳𪡞嘵哓嘸呒嘺𪡀嘽啴噅𠯠噓嘘噚㖊噝咝噞𪡋噠哒噥哝噦哕噯嗳噲哙噴喷噸吨嚀咛嚇吓嚌哜嚐尝嚕噜嚙啮嚛𪠸嚥咽嚦呖嚧𠰷嚨咙嚮向嚲亸嚳喾嚴严嚶嘤嚽𪢕囀啭囁嗫囂嚣囃𠱞囅冁囈呓囉啰囌苏囑嘱囒𪢠囪囱圇囵國国圍围園园圓圆圖图團团圞𪢮垻坝埡垭埨𫭢埬𪣆埰采執执堅坚堊垩堖垴堚𪣒堝埚堯尧報报場场塊块塋茔塏垲塒埘塗涂塚冢塢坞塤埙塵尘塸𫭟塹堑塿𪣻墊垫墜坠墠𫮃墮堕墰坛墲𪢸墳坟墶垯墻墙墾垦壇坛壈𡒄壋垱壎埙壓压壗𡋤壘垒壙圹壚垆壜坛壞坏壟垄壠垅壢坜壣𪤚壩坝壪塆壯壮壺壶壼壸壽寿夠够夢梦夾夹奐奂奧奥奩奁奪夺奬奖奮奋奼姹妝妆姍姗姦奸娙𫰛娛娱婁娄婡𫝫婦妇婭娅媈𫝨媧娲媯妫媰㛀媼媪媽妈嫋袅嫗妪嫵妩嫺娴嫻娴嫿婳嬀妫嬃媭嬇𫝬嬈娆嬋婵嬌娇嬙嫱嬡嫒嬣𪥰嬤嬷嬦𫝩嬪嫔嬰婴嬸婶嬻𪥿孃娘孄𫝮孆𫝭孇𪥫孋㛤孌娈孎𡠟孫孙學学孻𡥧孾𪧀孿孪宮宫寀采寠𪧘寢寝實实寧宁審审寫写寬宽寵宠寶宝將将專专尋寻對对導导尷尴屆届屍尸屓屃屜屉屢屡層层屨屦屩𪨗屬属岡冈峯峰峴岘島岛峽峡崍崃崑昆崗岗崢峥崬岽嵐岚嵗岁嵼𡶴嵽𫶇嵾㟥嶁嵝嶄崭嶇岖嶈𡺃嶔嵚嶗崂嶘𡺄嶠峤嶢峣嶧峄嶨峃嶮崄嶸嵘嶹𫝵嶺岭嶼屿嶽岳巊𪩎巋岿巒峦巔巅巖岩巗𪨷巘𪩘巰巯巹卺帥帅師师帳帐帶带幀帧幃帏幓㡎幗帼幘帻幝𪩷幟帜幣币幩𪩸幫帮幬帱幹干幾几庫库廁厕廂厢廄厩廈厦廎庼廕荫廚厨廝厮廞𫷷廟庙廠厂廡庑廢废廣广廧𪪞廩廪廳厅弒弑弔吊弳弪張张強强彃𪪼彄𫸩彆别彈弹彌弥彎弯彔录彙汇彠彟彥彦彫雕彲彨彿佛後后徑径從从徠徕復复徹彻徿𪫌恆恒恥耻悅悦悞悮悵怅悶闷悽凄惡恶惱恼惲恽惻恻愛爱愜惬愨悫愴怆愷恺愻𢙏愾忾慄栗態态慍愠慘惨慚惭慟恸慣惯慤悫慪怄慫怂慮虑慳悭慶庆慺㥪慼戚慾欲憂忧憊惫憐怜憑凭憒愦憖慭憚惮憢𢙒憤愤憫悯憮怃憲宪憶忆憸𪫺憹𢙐懀𢙓懇恳應应懌怿懍懔懎𢠁懞蒙懟怼懣懑懤㤽懨恹懲惩懶懒懷怀懸悬懺忏懼惧懾慑戀恋戇戆戔戋戧戗戩戬戱戯戲戏戶户拋抛挩捝挱挲挾挟捨舍捫扪捱挨捲卷掃扫掄抡掆㧏掗挜掙挣掚𪭵掛挂採采揀拣揚扬換换揮挥揯搄損损搖摇搗捣搵揾搶抢摋𢫬摐𪭢摑掴摜掼摟搂摯挚摳抠摶抟摺折摻掺撈捞撊𪭾撏挦撐撑撓挠撝㧑撟挢撣掸撥拨撧𪮖撫抚撲扑撳揿撻挞撾挝撿捡擁拥擄掳擇择擊击擋挡擓㧟擔担據据擟𪭧擠挤擫𢬍擬拟擯摈擰拧擱搁擲掷擴扩擷撷擺摆擻擞擼撸擽㧰擾扰攄摅攆撵攋𪮶攏拢攔拦攖撄攙搀攛撺攜携攝摄攢攒攣挛攤摊攪搅攬揽敎教敓敚敗败敘叙敵敌數数斂敛斃毙斅𢽾斆敩斕斓斬斩斷断斸𣃁旂旗旣既昇升時时晉晋晛𬀪晝昼暈晕暉晖暐𬀩暘旸暢畅暫暂曄晔曆历曇昙曉晓曊𪰶曏向曖暧曠旷曥𣆐曨昽曬晒書书會会朥𦛨朧胧朮术東东枴拐柵栅柺拐査查桱𣐕桿杆梔栀梖𪱷梘枧梜𬂩條条梟枭梲棁棄弃棊棋棖枨棗枣棟栋棡㭎棧栈棲栖棶梾椏桠椲㭏楇𣒌楊杨楓枫楨桢業业極极榘矩榦干榪杩榮荣榲榅榿桤構构槍枪槓杠槤梿槧椠槨椁槫𣏢槮椮槳桨槶椢槼椝樁桩樂乐樅枞樑梁樓楼標标樞枢樠𣗊樢㭤樣样樤𣔌樧榝樫㭴樳桪樸朴樹树樺桦樿椫橈桡橋桥機机橢椭橫横橯𣓿檁檩檉柽檔档檜桧檟槚檢检檣樯檭𣘴檮梼檯台檳槟檵𪲛檸柠檻槛櫃柜櫅𪲎櫍𬃊櫓橹櫚榈櫛栉櫝椟櫞橼櫟栎櫠𪲮櫥橱櫧槠櫨栌櫪枥櫫橥櫬榇櫱蘖櫳栊櫸榉櫻樱欄栏欅榉欇𪳍權权欍𣐤欏椤欐𪲔欑𪴙欒栾欓𣗋欖榄欘𣚚欞棂欽钦歎叹歐欧歟欤歡欢歲岁歷历歸归歿殁殘残殞殒殢𣨼殤殇殨㱮殫殚殭僵殮殓殯殡殰㱩殲歼殺杀殻壳殼壳毀毁毆殴毊𪵑毿毵氂牦氈毡氌氇氣气氫氢氬氩氭𣱝氳氲氾泛汎泛汙污決决沒没沖冲況况泝溯洩泄洶汹浹浃浿𬇙涇泾涗涚涼凉淒凄淚泪淥渌淨净淩凌淪沦淵渊淶涞淺浅渙涣減减渢沨渦涡測测渾浑湊凑湋𣲗湞浈湧涌湯汤溈沩準准溝沟溡𪶄溫温溮浉溳涢溼湿滄沧滅灭滌涤滎荥滙汇滬沪滯滞滲渗滷卤滸浒滻浐滾滚滿满漁渔漊溇漍𬇹漚沤漢汉漣涟漬渍漲涨漵溆漸渐漿浆潁颍潑泼潔洁潕𣲘潙沩潚㴋潛潜潣𫞗潤润潯浔潰溃潷滗潿涠澀涩澅𣶩澆浇澇涝澐沄澗涧澠渑澤泽澦滪澩泶澫𬇕澬𫞚澮浍澱淀澾㳠濁浊濃浓濄㳡濆𣸣濕湿濘泞濚溁濛蒙濜浕濟济濤涛濧㳔濫滥濰潍濱滨濺溅濼泺濾滤濿𪵱瀂澛瀃𣽷瀅滢瀆渎瀇㲿瀉泻瀏浏瀕濒瀘泸瀝沥瀟潇瀠潆瀦潴瀧泷瀨濑瀲潋瀾澜灃沣灄滠灍𫞝灑洒灒𪷽灕漓灘滩灙𣺼灝灏灡㳕灣湾灤滦灧滟灩滟災灾為为烏乌烴烃無无煇𪸩煉炼煒炜煙烟煢茕煥焕煩烦煬炀煱㶽熂𪸕熅煴熉𤈶熌𤇄熒荧熓𤆡熗炝熚𤇹熡𤋏熰𬉼熱热熲颎熾炽燀𬊤燁烨燈灯燉炖燒烧燖𬊈燙烫燜焖營营燦灿燬毁燭烛燴烩燶㶶燻熏燼烬燾焘爃𫞡爄𤇃爇𦶟爍烁爐炉爖𤇭爛烂爥𪹳爧𫞠爭争爲为爺爷爾尔牀床牆墙牘牍牽牵犖荦犛牦犞𪺭犢犊犧牺狀状狹狭狽狈猌𪺽猙狰猶犹猻狲獁犸獃呆獄狱獅狮獊𪺷獎奖獨独獩𤞃獪狯獫猃獮狝獰狞獱㺍獲获獵猎獷犷獸兽獺獭獻献獼猕玀猡玁𤞤珼𫞥現现琱雕琺珐琿珲瑋玮瑒玚瑣琐瑤瑶瑩莹瑪玛瑲玱瑻𪻲瑽𪻐璉琏璊𫞩璕𬍤璗𬍡璝𪻺璡琎璣玑璦瑷璫珰璯㻅環环璵玙璸瑸璼𫞨璽玺璾𫞦璿璇瓄𪻨瓅𬍛瓊琼瓏珑瓔璎瓕𤦀瓚瓒瓛𤩽甌瓯甕瓮產产産产甦苏甯宁畝亩畢毕異异畵画當当畼𪽈疇畴疊叠痙痉痠酸痮𪽪痾疴瘂痖瘋疯瘍疡瘓痪瘞瘗瘡疮瘧疟瘮瘆瘱𪽷瘲疭瘺瘘瘻瘘療疗癆痨癇痫癉瘅癐𤶊癒愈癘疠癟瘪癡痴癢痒癤疖癥症癧疬癩癞癬癣癭瘿癮瘾癰痈癱瘫癲癫發发皁皂皚皑皟𤾀皰疱皸皲皺皱盃杯盜盗盞盏盡尽監监盤盘盧卢盨𪾔盪荡眝𪾣眞真眥眦眾众睍𪾢睏困睜睁睞睐瞘眍瞜䁖瞞瞒瞤𥆧瞶瞆瞼睑矇蒙矉𪾸矑𪾦矓眬矚瞩矯矫硃朱硜硁硤硖硨砗硯砚碕埼碙𥐻碩硕碭砀碸砜確确碼码碽䂵磑硙磚砖磠硵磣碜磧碛磯矶磽硗磾䃅礄硚礆硷礎础礐𬒈礒𥐟礙碍礦矿礪砺礫砾礬矾礮𪿫礱砻祕秘祿禄禍祸禎祯禕祎禡祃禦御禪禅禮礼禰祢禱祷禿秃秈籼稅税稈秆稏䅉稜棱稟禀種种稱称穀谷穇䅟穌稣積积穎颖穠秾穡穑穢秽穩稳穫获穭穞窩窝窪洼窮穷窯窑窵窎窶窭窺窥竄窜竅窍竇窦竈灶竊窃竚𥩟竪竖竱𫁟競竞筆笔筍笋筧笕筴䇲箇个箋笺箏筝節节範范築筑篋箧篔筼篘𥬠篠筿篢𬕂篤笃篩筛篳筚篸𥮾簀箦簂𫂆簍篓簑蓑簞箪簡简簢𫂃簣篑簫箫簹筜簽签簾帘籃篮籅𥫣籋𥬞籌筹籔䉤籙箓籛篯籜箨籟籁籠笼籤签籩笾籪簖籬篱籮箩籲吁粵粤糉粽糝糁糞粪糧粮糰团糲粝糴籴糶粜糹纟糺𫄙糾纠紀纪紂纣紃𬘓約约紅红紆纡紇纥紈纨紉纫紋纹納纳紐纽紓纾純纯紕纰紖纼紗纱紘纮紙纸級级紛纷紜纭紝纴紞𬘘紟𫄛紡纺紬䌷紮扎細细紱绂紲绁紳绅紵纻紹绍紺绀紼绋紿绐絀绌絁𫄟終终絃弦組组絅䌹絆绊絍𫟃絎绗結结絕绝絙𫄠絛绦絝绔絞绞絡络絢绚絥𫄢給给絧𫄡絨绒絪𬘡絰绖統统絲丝絳绛絶绝絹绢絺𫄨綀𦈌綁绑綃绡綄𬘫綆绠綇𦈋綈绨綉绣綋𫟄綌绤綎𬘩綏绥綐䌼綑捆經经綖𫄧綜综綝𬘭綞缍綟𫄫綠绿綡𫟅綢绸綣绻綧𬘯綪𬘬綫线綬绶維维綯绹綰绾綱纲網网綳绷綴缀綸纶綹绺綺绮綻绽綽绰綾绫綿绵緄绲緇缁緊紧緋绯緍𦈏緑绿緒绪緓绬緔绱緗缃緘缄緙缂緝缉緞缎緟𫟆締缔緡缗緣缘緤𫄬緦缌編编緩缓緬缅緮𫄭緯纬緰𦈕緱缑緲缈練练緶缏緷𦈉緸𦈑緹缇緻致緼缊縈萦縉缙縊缢縋缒縍𫄰縎𦈔縐绉縑缣縕缊縗缞縛缚縝缜縞缟縟缛縣县縧绦縫缝縬𦈚縭缡縮缩縯𬙂縰𫄳縱纵縲缧縳䌸縴纤縵缦縶絷縷缕縸𫄲縹缥縺𦈐總总績绩繂𫄴繃绷繅缫繆缪繈𫄶繏𦈝繐𰬸繒缯繓𦈛織织繕缮繚缭繞绕繟𦈎繡绣繢缋繨𫄤繩绳繪绘繫系繬𫄱繭茧繮缰繯缳繰缲繳缴繶𫄷繷𫄣繸䍁繹绎繻𦈡繼继繽缤繾缱繿䍀纁𫄸纆𬙊纇颣纈缬纊纩續续纍累纏缠纓缨纔才纕𬙋纖纤纗𫄹纘缵纚𫄥纜缆缽钵罃䓨罈坛罌罂罎坛罰罚罵骂罷罢羅罗羆罴羈羁羋芈羣群羥羟羨羡義义羵𫅗羶膻習习翫玩翬翚翹翘翽翙耬耧耮耢聖圣聞闻聯联聰聪聲声聳耸聵聩聶聂職职聹聍聻𫆏聽听聾聋肅肃脅胁脈脉脛胫脣唇脥𣍰脩修脫脱脹胀腎肾腖胨腡脶腦脑腪𣍯腫肿腳脚腸肠膃腽膕腘膚肤膞䏝膠胶膢𦝼膩腻膹𪱥膽胆膾脍膿脓臉脸臍脐臏膑臗𣎑臘腊臚胪臟脏臠脔臢臜臥卧臨临臺台與与興兴舉举舊旧舘馆艙舱艣𫇛艤舣艦舰艫舻艱艰艷艳芻刍苧苎茲兹荊荆莊庄莖茎莢荚莧苋菕𰰨華华菴庵菸烟萇苌萊莱萬万萴荝萵莴葉叶葒荭葝𫈎葤荮葦苇葯药葷荤蒍𫇭蒐搜蒓莼蒔莳蒕蒀蒞莅蒭𫇴蒼苍蓀荪蓆席蓋盖蓧𦰏蓮莲蓯苁蓴莼蓽荜蔄𬜬蔔卜蔘参蔞蒌蔣蒋蔥葱蔦茑蔭荫蔯𫈟蔿𫇭蕁荨蕆蒇蕎荞蕒荬蕓芸蕕莸蕘荛蕝𫈵蕢蒉蕩荡蕪芜蕭萧蕳𫈉蕷蓣蕽𫇽薀蕰薆𫉁薈荟薊蓟薌芗薑姜薔蔷薘荙薟莶薦荐薩萨薳䓕薴苧薵䓓薺荠藍蓝藎荩藝艺藥药藪薮藭䓖藴蕴藶苈藷𫉄藹蔼藺蔺蘀萚蘄蕲蘆芦蘇苏蘊蕴蘚藓蘞蔹蘟𦻕蘢茏蘭兰蘺蓠蘿萝虆蔂虉𬟁處处虛虚虜虏號号虧亏虯虬蛺蛱蛻蜕蜆蚬蝀𬟽蝕蚀蝟猬蝦虾蝨虱蝸蜗螄蛳螞蚂螢萤螮䗖螻蝼螿螀蟂𫋇蟄蛰蟈蝈蟎螨蟘𫋌蟜𫊸蟣虮蟬蝉蟯蛲蟲虫蟳𫊻蟶蛏蟻蚁蠀𧏗蠁蚃蠅蝇蠆虿蠍蝎蠐蛴蠑蝾蠔蚝蠙𧏖蠟蜡蠣蛎蠦𫊮蠨蟏蠱蛊蠶蚕蠻蛮蠾𧑏衆众衊蔑術术衕同衚胡衛卫衝冲袞衮裊袅裏里補补裝装裡里製制複复褌裈褘袆褲裤褳裢褸褛褻亵襀𫌀襇裥襉裥襏袯襓𫋹襖袄襗𫋷襘𫋻襝裣襠裆襤褴襪袜襯衬襰𧝝襲袭襴襕襵𫌇覈核見见覎觃規规覓觅視视覘觇覛𫌪覡觋覥觍覦觎親亲覬觊覯觏覲觐覷觑覹𫌭覺觉覼𫌨覽览覿觌觀观觴觞觶觯觸触訁讠訂订訃讣計计訊讯訌讧討讨訏𬣙訐讦訑𫍙訒讱訓训訕讪訖讫記记訛讹訜𫍛訝讶訞𫍚訟讼訢䜣訣诀訥讷訨𫟞訩讻訪访設设許许訴诉訶诃診诊註注証证詀𧮪詁诂詆诋詊𫟟詎讵詐诈詑𫍡詒诒詓𫍜詔诏評评詖诐詗诇詘诎詛诅詝𬣞詞词詠咏詡诩詢询詣诣試试詩诗詪𬣳詫诧詬诟詭诡詮诠詰诘話话該该詳详詵诜詷𫍣詼诙詿诖誂𫍥誄诔誅诛誆诓誇夸誋𫍪誌志認认誑诳誒诶誕诞誘诱誚诮語语誠诚誡诫誣诬誤误誥诰誦诵誨诲說说誫𫍨説说誰谁課课誳𫍮誴𫟡誶谇誷𫍬誹诽誺𫍧誼谊誾訚調调諂谄諄谆談谈諉诿請请諍诤諏诹諑诼諒谅諓𬣡論论諗谂諛谀諜谍諝谞諞谝諟𬤊諡谥諢诨諣𫍩諤谔諥𫍳諦谛諧谐諭谕諯𫍱諰𫍰諱讳諲𬤇諳谙諴𫍯諶谌諷讽諸诸諺谚諼谖諾诺謀谋謁谒謂谓謄誊謅诌謆𫍸謉𫍷謊谎謎谜謏𫍲謐谧謔谑謖谡謗谤謙谦謚谥講讲謝谢謠谣謡谣謨谟謫谪謬谬謭谫謯𫍹謱𫍴謳讴謸𫍵謹谨謾谩譁哗譂𫟠譅𰶎譆𫍻證证譊𫍢譎谲譏讥譑𫍤譓𬤝譖谮識识譙谯譚谭譜谱譞𫍽譟噪譨𫍦譫谵譭毁譯译議议譴谴護护譸诪譽誉讀读讅谉變变讋詟讌䜩讎雠讒谗讓让讕谰讖谶讚赞讜谠讞谳豈岂豎竖豐丰豔艳豬猪豵𫎆豶豮貓猫貗𫎌貙䝙貝贝貞贞貟贠負负財财貢贡貧贫貨货販贩貪贪貫贯責责貯贮貰贳貲赀貳贰貴贵貶贬貸贷貺贶費费貼贴貽贻貿贸賀贺賁贲賂赂賃赁賄贿賅赅資资賈贾賊贼賑赈賒赊賓宾賕赇賙赒賚赉賜赐賝𫎩賞赏賟𧹖賠赔賡赓賢贤賣卖賤贱賦赋賧赕質质賫赍賬账賭赌賰䞐賴赖賵赗賺赚賻赙購购賽赛賾赜贃𧹗贄贽贅赘贇赟贈赠贉𫎫贊赞贋赝贍赡贏赢贐赆贑𫎬贓赃贔赑贖赎贗赝贚𫎦贛赣贜赃赬赪趕赶趙赵趨趋趲趱跡迹踐践踰逾踴踊蹌跄蹔𫏐蹕跸蹟迹蹠跖蹣蹒蹤踪蹳𫏆蹺跷蹻𫏋躂跶躉趸躊踌躋跻躍跃躎䟢躑踯躒跞躓踬躕蹰躘𨀁躚跹躝𨅬躡蹑躥蹿躦躜躪躏軀躯軉𨉗車车軋轧軌轨軍军軏𫐄軑轪軒轩軔轫軕𫐅軗𨐅軛轭軜𫐇軝𬨂軟软軤轷軨𫐉軫轸軬𫐊軲轱軷𫐈軸轴軹轵軺轺軻轲軼轶軾轼軿𫐌較较輄𨐈輅辂輇辁輈辀載载輊轾輋𪨶輒辄輓挽輔辅輕轻輖𫐏輗𫐐輛辆輜辎輝辉輞辋輟辍輢𫐎輥辊輦辇輨𫐑輩辈輪轮輬辌輮𫐓輯辑輳辏輶𬨎輷𫐒輸输輻辐輼辒輾辗輿舆轀辒轂毂轄辖轅辕轆辘轇𫐖轉转轊𫐕轍辙轎轿轐𫐗轔辚轗𫐘轟轰轠𫐙轡辔轢轹轣𫐆轤轳辦办辭辞辮辫辯辩農农迴回逕迳這这連连週周進进遊游運运過过達达違违遙遥遜逊遞递遠远遡溯適适遱𫐷遲迟遷迁選选遺遗遼辽邁迈還还邇迩邊边邏逻邐逦郟郏郵邮鄆郓鄉乡鄒邹鄔邬鄖郧鄟𫑘鄧邓鄩𬩽鄭郑鄰邻鄲郸鄳𫑡鄴邺鄶郐鄺邝酇酂酈郦醃腌醖酝醜丑醞酝醟蒏醣糖醫医醬酱醱酦醲𬪩醶𫑷釀酿釁衅釃酾釅酽釋释釐厘釒钅釓钆釔钇釕钌釗钊釘钉釙钋釚𫟲針针釟𫓥釣钓釤钐釦扣釧钏釨𫓦釩钒釲𫟳釳𨰿釴𬬩釵钗釷钍釹钕釺钎釾䥺釿𬬱鈀钯鈁钫鈃钘鈄钭鈅钥鈆𫓪鈇𫓧鈈钚鈉钠鈋𨱂鈍钝鈎钩鈐钤鈑钣鈒钑鈔钞鈕钮鈖𫟴鈗𫟵鈛𫓨鈞钧鈠𨱁鈡钟鈣钙鈥钬鈦钛鈧钪鈮铌鈯𨱄鈰铈鈲𨱃鈳钶鈴铃鈷钴鈸钹鈹铍鈺钰鈽钸鈾铀鈿钿鉀钾鉁𨱅鉆钻鉈铊鉉铉鉊𬬿鉋铇鉍铋鉑铂鉔𫓬鉕钷鉗钳鉚铆鉛铅鉝𫟷鉞钺鉠𫓭鉢钵鉤钩鉥𬬸鉦钲鉧𬭁鉬钼鉭钽鉮𬬹鉳锫鉶铏鉷𫟹鉸铰鉺铒鉻铬鉽𫟸鉾𫓴鉿铪銀银銁𫓲銂𫟻銃铳銅铜銈𫓯銊𫓰銍铚銏𫟶銑铣銓铨銖铢銘铭銚铫銛铦銜衔銠铑銣铷銥铱銦铟銨铵銩铥銪铕銫铯銬铐銱铞銳锐銶𨱇銷销銹锈銻锑銼锉鋁铝鋂𰾄鋃锒鋅锌鋇钡鋉𨱈鋌铤鋏铗鋐𬭎鋒锋鋗𫓶鋙铻鋝锊鋟锓鋠𫓵鋣铘鋤锄鋥锃鋦锔鋨锇鋩铓鋪铺鋭锐鋮铖鋯锆鋰锂鋱铽鋶锍鋸锯鋹𬬮鋼钢錀𬬭錁锞錂𨱋錄录錆锖錇锫錈锩錏铔錐锥錒锕錕锟錘锤錙锱錚铮錛锛錜𫓻錝𫓽錞𬭚錟锬錠锭錡锜錢钱錤𫓹錥𫓾錦锦錨锚錩锠錫锡錮锢錯错録录錳锰錶表錸铼錼镎錽𫓸鍀锝鍁锨鍃锪鍄𨱉鍅钫鍆钔鍇锴鍈锳鍉𫔂鍋锅鍍镀鍒𫔄鍔锷鍘铡鍚钖鍛锻鍠锽鍤锸鍥锲鍩锘鍬锹鍭𬭤鍮𨱎鍰锾鍵键鍶锶鍺锗鍼针鎂镁鎄锿鎇镅鎈𫟿鎊镑鎌镰鎍𫔅鎓𬭩鎔镕鎖锁鎘镉鎙𫔈鎚锤鎛镈鎝𨱏鎞𫔇鎡镃鎢钨鎣蓥鎦镏鎧铠鎩铩鎪锼鎬镐鎭镇鎮镇鎯𨱍鎰镒鎲镋鎳镍鎵镓鎶鿔鎷𨰾鎸镌鎿镎鏃镞鏆𨱌鏈链鏉𨱒鏌镆鏍镙鏏𬭬鏐镠鏑镝鏗铿鏘锵鏚𬭭鏜镗鏝镘鏞镛鏟铲鏡镜鏢镖鏤镂鏥𫔊鏦𫓩鏨錾鏰镚鏵铧鏷镤鏹镪鏺䥽鏻𬭸鏽锈鏾𫔌鐃铙鐄𨱑鐇𫔍鐈𫓱鐋铴鐍𫔎鐎𨱓鐏𨱔鐐镣鐒铹鐓镦鐔镡鐘钟鐙镫鐝镢鐠镨鐥䦅鐦锎鐧锏鐨镄鐩𬭼鐪𫓺鐫镌鐮镰鐯䦃鐲镯鐳镭鐵铁鐶镮鐸铎鐺铛鐼𫔁鐽𫟼鐿镱鑀𰾭鑄铸鑉𫠁鑊镬鑌镔鑑鉴鑒鉴鑔镲鑕锧鑞镴鑠铄鑣镳鑥镥鑪𬬻鑭镧鑰钥鑱镵鑲镶鑴𫔔鑷镊鑹镩鑼锣鑽钻鑾銮鑿凿钂镋長长門门閂闩閃闪閆闫閈闬閉闭閌闶閍𨸂閎闳閏闰閐𨸃閑闲間间閔闵閗𫔯閘闸閝𫠂閞𫔰閡阂閣阁閤合閥阀閨闺閩闽閫阃閬阆閭闾閱阅閲阅閵𫔴閶阊閹阉閻阎閼阏閽阍閾阈閿阌闃阒闆板闇暗闈闱闉𬮱闊阔闋阕闌阑闍阇闐阗闑𫔶闒阘闓闿闔阖闕阙闖闯關关闞阚闠阓闡阐闢辟闤阛闥闼陘陉陝陕陞升陣阵陰阴陳陈陸陆陽阳隉陧隊队階阶隑𬮿隕陨際际隤𬯎隨随險险隮𬯀隯陦隱隐隴陇隸隶隻只雋隽雖虽雙双雛雏雜杂雞鸡離离難难雲云電电霑沾霢霡霣𫕥霧雾霼𪵣霽霁靂雳靄霭靆叇靈灵靉叆靚靓靜静靝靔靧𫖃靨靥鞏巩鞝绱鞦秋鞽鞒鞾𫖇韁缰韃鞑韆千韉鞯韋韦韌韧韍韨韓韩韙韪韚𫠅韛𫖔韜韬韞韫韠𫖒韻韵響响頁页頂顶頃顷項项順顺頇顸須须頊顼頌颂頍𫠆頎颀頏颃預预頑顽頒颁頓顿頔𬱖頗颇領领頜颌頠𬱟頡颉頤颐頦颏頫𫖯頭头頮颒頰颊頲颋頴颕頵𫖳頷颔頸颈頹颓頻频頽颓顂𩓋顃𩖖顅𫖶顆颗題题額额顎颚顏颜顒颙顓颛顔颜顗𫖮顙颡顛颠類类顢颟顣𫖹顥颢顧顾顫颤顬颥顯显顰颦顱颅顳颞顴颧風风颭飐颮飑颯飒颰𩙥颱台颳刮颶飓颷𩙪颸飔颺飏颻飖颼飕颾𩙫飀飗飄飘飆飙飈飚飋𫗋飛飞飠饣飢饥飣饤飥饦飦𫗞飩饨飪饪飫饫飭饬飯饭飱飧飲饮飴饴飵𫗢飶𫗣飼饲飽饱飾饰飿饳餃饺餄饸餅饼餈糍餉饷養养餌饵餎饹餏饻餑饽餒馁餓饿餔𫗦餕馂餖饾餗𫗧餚肴餛馄餜馃餞饯餡馅餦𫗠餧𫗪館馆餪𫗬餫𫗥餭𫗮餳饧餶馉餷馇餸𩠌餺馎餼饩餾馏餿馊饁馌饃馍饅馒饈馐饉馑饊馓饋馈饌馔饑饥饒饶饗飨饘𫗴饜餍饞馋饟𫗵饠𫗩饢馕馬马馭驭馮冯馯𫘛馱驮馳驰馴驯馹驲馼𫘜駁驳駃𫘝駉𬳶駊𫘟駎𩧨駐驻駑驽駒驹駓𬳵駔驵駕驾駘骀駙驸駚𩧫駛驶駝驼駞𫘞駟驷駡骂駢骈駤𫘠駧𩧲駩𩧴駪𬳽駫𫘡駭骇駰骃駱骆駶𩧺駸骎駻𫘣駼𬳿駿骏騁骋騂骍騃𫘤騄𫘧騅骓騉𫘥騊𫘦騌骔騍骒騎骑騏骐騑𬴂騔𩨀騖骛騙骗騚𩨊騜𫘩騝𩨃騞𬴃騟𩨈騠𫘨騤骙騧䯄騪𩨄騫骞騭骘騮骝騰腾騱𫘬騴𫘫騵𫘪騶驺騷骚騸骟騻𫘭騼𫠋騾骡驀蓦驁骜驂骖驃骠驅驱驊骅驋𩧯驌骕驍骁驎𬴊驏骣驓𫘯驕骄驗验驙𫘰驚惊驛驿驟骤驢驴驤骧驥骥驦骦驨𫘱驪骊驫骉骯肮髏髅髒脏體体髕髌髖髋髮发鬆松鬍胡鬖𩭹鬚须鬠𫘽鬢鬓鬥斗鬧闹鬨哄鬩阋鬮阄鬱郁鬹鬶魎魉魘魇魚鱼魛鱽魟𫚉魢鱾魥𩽹魦𫚌魨鲀魯鲁魴鲂魵𫚍魷鱿魺鲄魽𫠐鮀𬶍鮁鲅鮃鲆鮄𫚒鮅𫚑鮆𫚖鮈𬶋鮊鲌鮋鲉鮍鲏鮎鲇鮐鲐鮑鲍鮒鲋鮓鲊鮚鲒鮜鲘鮝鲞鮞鲕鮟𩽾鮠𬶏鮡𬶐鮣䲟鮤𫚓鮦鲖鮪鲔鮫鲛鮭鲑鮮鲜鮯𫚗鮰𫚔鮳鲓鮵𫚛鮶鲪鮸𩾃鮺鲝鮿𫚚鯀鲧鯁鲠鯄𩾁鯆𫚙鯇鲩鯉鲤鯊鲨鯒鲬鯔鲻鯕鲯鯖鲭鯗鲞鯛鲷鯝鲴鯞𫚡鯡鲱鯢鲵鯤鲲鯧鲳鯨鲸鯪鲮鯫鲰鯬𫚞鯰鲶鯱𩾇鯴鲺鯶𩽼鯷鳀鯻𬶟鯽鲫鯾𫚣鯿鳊鰁鳈鰂鲗鰃鳂鰆䲠鰈鲽鰉鳇鰊𬶠鰋𫚢鰌䲡鰍鳅鰏鲾鰐鳄鰑𫚊鰒鳆鰓鳃鰕𫚥鰛鳁鰜鳒鰟鳑鰠鳋鰣鲥鰤𫚕鰥鳏鰦𫚤鰧䲢鰨鳎鰩鳐鰫𫚦鰭鳍鰮鳁鰱鲢鰲鳌鰳鳓鰵鳘鰶𬶭鰷鲦鰹鲣鰺鲹鰻鳗鰼鳛鰽𫚧鰾鳔鱀𬶨鱂鳉鱄𫚋鱅鳙鱆𫠒鱇𩾌鱈鳕鱉鳖鱊𫚪鱒鳟鱔鳝鱖鳜鱗鳞鱘鲟鱚𬶮鱝鲼鱟鲎鱠鲙鱢𫚫鱣鳣鱤鳡鱧鳢鱨鲿鱭鲚鱮𫚈鱯鳠鱲𫚭鱷鳄鱸鲈鱺鲡鳥鸟鳧凫鳩鸠鳬凫鳲鸤鳳凤鳴鸣鳶鸢鳷𫛛鳼𪉃鳽𫛚鳾䴓鴀𫛜鴃𫛞鴅𫛝鴆鸩鴇鸨鴉鸦鴐𫛤鴒鸰鴔𫛡鴕鸵鴗𫁡鴛鸳鴜𪉈鴝鸲鴞鸮鴟鸱鴣鸪鴥𫛣鴦鸯鴨鸭鴮𫛦鴯鸸鴰鸹鴲𪉆鴳𫛩鴴鸻鴷䴕鴻鸿鴽𫛪鴿鸽鵁䴔鵂鸺鵃鸼鵊𫛥鵏𬷕鵐鹀鵑鹃鵒鹆鵓鹁鵚𪉍鵜鹈鵝鹅鵟𫛭鵠鹄鵡鹉鵧𫛨鵩𫛳鵪鹌鵫𫛱鵬鹏鵮鹐鵯鹎鵲鹊鵷鹓鵾鹍鶄䴖鶇鸫鶉鹑鶊鹒鶌𫛵鶒𫛶鶓鹋鶖鹙鶗𫛸鶘鹕鶚鹗鶠𬸘鶡鹖鶥鹛鶦𫛷鶩鹜鶪䴗鶬鸧鶭𫛯鶯莺鶰𫛫鶱𬸣鶲鹟鶴鹤鶹鹠鶺鹡鶻鹘鶼鹣鶿鹚鷀鹚鷁鹢鷂鹞鷄鸡鷅𫛽鷉䴘鷊鹝鷐𫜀鷓鹧鷔𪉑鷖鹥鷗鸥鷙鸷鷚鹨鷟𬸦鷣𫜃鷤𫛴鷥鸶鷦鹪鷨𪉊鷩𫜁鷫鹔鷭𬸪鷯鹩鷲鹫鷳鹇鷴鹇鷷𫜄鷸鹬鷹鹰鷺鹭鷽鸴鷿𬸯鸂㶉鸇鹯鸊䴙鸋𫛢鸌鹱鸏鹲鸑𬸚鸕鸬鸗𫛟鸘鹴鸚鹦鸛鹳鸝鹂鸞鸾鹵卤鹹咸鹺鹾鹼碱鹽盐麗丽麥麦麨𪎊麩麸麫面麬𤿲麯曲麲𪎉麳𪎌麷𫜑黃黄黌黉點点黨党黲黪黴霉黶黡黷黩黽黾黿鼋鼂鼌鼉鼍鼕冬鼴鼹齊齐齋斋齎赍齏齑齒齿齔龀齕龁齗龂齘𬹼齙龅齜龇齟龃齠龆齡龄齣出齦龈齩𫜪齪龊齬龉齭𫜭齮𬺈齯𫠜齰𫜬齲龋齴𫜮齶腭齷龌齼𬺓齾𫜰龍龙龎厐龐庞龑䶮龓𫜲龔龚龕龛龜龟龭𩨎龯𨱆鿁䜤鿓鿒𠁞𠀾𠌥𠆿𠏢𠉗𠐊𫝋𠗣㓆𠞆𠛆𠠎𠚳𠬙𪠡𠽃𪠺𠿕𪜎𡂡𪢒𡃄𪡺𡃕𠴛𡃤𪢐𡄔𠴢𡄣𠵸𡅏𠲥𡅯𪢖𡑍𫭼𡑭𡋗𡓁𪤄𡓾𡋀𡔖𡍣𡞵㛟𡟫𫝪𡠹㛿𡢃㛠𡮉𡭜𡮣𡭬𡳳𡳃𡸗𪨩𡹬𪨹𡻕岁𡽗𡸃𡾱㟜𡿖𪩛𢍰𪪴𢠼𢙑𢣐𪬚𢣚𢘝𢣭𢘞𢤩𪫡𢤱𢘙𢤿𪬯𢯷𪭝𢶒𪭯𢶫𢫞𢷮𢫊𢹿𢬦𢺳𪮳𣈶暅𣋋𣈣𣍐𫧃𣙎㭣𣜬𪳗𣝕𣘷𣞻𣘓𣠩𣞎𣠲𣑶𣯩𣯣𣯴𣭤𣯶毶𣽏𪶮𣾷㳢𣿉𣶫𤁣𣺽𤄷𪶒𤅶𣷷𤑳𤎻𤑹𪹀𤒎𤊀𤒻𪹹𤓌𪹠𤓎𤎺𤓩𤊰𤘀𪺣𤛮𤙯𤛱𫞢𤜆𪺪𤠮𪺸𤢟𤝢𤢻𢢐𤩂𫞧𤪺㻘𤫩㻏𤬅𪼴𤳷𪽝𤳸𤳄𤷃𪽭𤸫𤶧𤺔𪽴𥊝𥅿𥌃𥅘𥏝𪿊𥕥𥐰𥖅𥐯𥖲𪿞𥗇𪿵𥗽𬒗𥜐𫀓𥜰𫀌𥞵𥞦𥢢䅪𥢶𫞷𥢷𫀮𥨐𥧂𥪂𥩺𥯤𫁳𥴨𫂖𥴼𫁺𥵃𥱔𥵊𥭉𥶽𫁱𥸠𥮋𥻦𫂿𥼽𥹥𥽖𥺇𥾯𫄝𥿊𦈈𦀖𫄦𦂅𦈒𦃄𦈗𦃩𫄯𦅇𫄪𦅈𫄵𦆲𫟇𦒀𫅥𦔖𫅼𦘧𡳒𦟼𫆝𦠅𫞅𦡝𫆫𦢈𣍨𦣎𦟗𦧺𫇘𦪙䑽𦪽𦨩𦱌𫇪𦾟𦶻𧎈𧌥𧒯𫊹𧔥𧒭𧕟𧉐𧜗䘞𧜵䙊𧝞䘛𧞫𫌋𧟀𧝧𧡴𫌫𧢄𫌬𧦝𫍞𧦧𫍟𧩕𫍭𧩙䜥𧩼𫍶𧫝𫍺𧬤𫍼𧭈𫍾𧭹𫍐𧳟𧳕𧵳䞌𧶔𧹓𧶧䞎𧷎𪠀𧸘𫎨𧹈𪥠𧽯𫎸𨂐𫏌𨄣𨀱𨅍𨁴𨆪𫏕𨇁𧿈𨇞𨅫𨇤𫏨𨇰𫏞𨇽𫏑𨈊𨂺𨈌𨄄𨊰䢀𨊸䢁𨊻𨐆𨋢䢂𨌈𫐍𨍰𫐔𨎌𫐋𨎮𨐉𨏠𨐇𨏥𨐊𨞺𫟫𨟊𫟬𨢿𨡙𨣈𨡺𨣞𨟳𨣧𨠨𨤻𨤰𨥛𨱀𨥟𫓫𨦫䦀𨧀𬭊𨧜䦁𨧰𫟽𨧱𨱊𨨏𬭛𨨛𫓼𨨢𫓿𨩰𫟾𨪕𫓮𨫒𨱐𨬖𫔏𨭆𬭶𨭎𬭳𨭖𫔑𨭸𫔐𨮂𨱕𨮳𫔒𨯅䥿𨯟𫔓𨰃𫔉𨰋𫓳𨰥𫔕𨰲𫔃𨲳𫔖𨳑𨸁𨳕𨸀𨴗𨸅𨴹𫔲𨵩𨸆𨵸𨸇𨶀𨸉𨶏𨸊𨶮𨸌𨶲𨸋𨷲𨸎𨼳𫔽𨽏𨸘𩀨𫕚𩅙𫕨𩎖𫖑𩎢𩏾𩏂𫖓𩏠𫖖𩏪𩏽𩏷𫃗𩑔𫖪𩒎𫖭𩓣𩖕𩓥𫖵𩔑𫖷𩔳𫖴𩖰𫠇𩗀𩙦𩗓𫗈𩗴𫗉𩘀𩙩𩘝𩙭𩘹𩙨𩘺𩙬𩙈𩙰𩚛𩟿𩚥𩠀𩚩𫗡𩚵𩠁𩛆𩠂𩛌𫗤𩛡𫗨𩛩𩠃𩜇𩠉𩜦𩠆𩜵𩠊𩝔𩠋𩝽𫗳𩞄𩠎𩞦𩠏𩞯䭪𩟐𩠅𩟗𫗚𩠴𩠠𩡣𩡖𩡺𩧦𩢡𩧬𩢴𩧵𩢸𩧳𩢾𩧮𩣏𩧶𩣑䯃𩣫𩧸𩣵𩧻𩣺𩧼𩤊𩧩𩤙𩨆𩤲𩨉𩤸𩨅𩥄𩨋𩥇𩨍𩥉𩧱𩥑𩨌𩦠𫠌𩧆𩨐𩭙𩬣𩯁𫙂𩯳𩯒𩰀𩬤𩰹𩰰𩳤𩲒𩴵𩴌𩵦𫠏𩵩𩽺𩵹𩽻𩶁𫚎𩶘䲞𩶰𩽿𩶱𩽽𩷰𩾄𩸃𩾅𩸄𫚝𩸡𫚟𩸦𩾆𩻗𫚨𩻬𫚩𩻮𫚘𩼶𫚬𩽇𩾎𩿅𫠖𩿤𫛠𩿪𪉄𪀖𫛧𪀦𪉅𪀾𪉋𪁈𪉉𪁖𪉌𪂆𪉎𪃍𪉐𪃏𪉏𪃒𫛻𪃧𫛹𪄆𪉔𪄕𪉒𪅂𫜂𪆷𫛾𪇳𪉕𪈼𱊜𪉸𫜊𪋿𫧮𪌭𫜓𪍠𫜕𪓰𫜟𪔵𪔭𪘀𪚏𪘯𪚐𪙏𫜯𪟖𠛾𪷓𣶭𫒡𫓷𫜦𫜫')
      simplified=new Map()
      for(let i=0;i<chars.length;i+=2)simplified.set(chars[i],chars[i+1])
    }
    return Array.from(text,c=>simplified.get(c)||c).join('')
  }
  function benchmarkQuality(text,clip){
    const chinese=/普通话|粤语|中文|^录音$/.test(clip.label)
    const form=s=>numbers(chinese?foldChinese(s):s)
    return accuracy(form(text.slice(0,512)),form(clip.reference))
  }
  const remote=p=>p.mode==='byok'||p.remote===true||
    (p.remote!==false && !p.browser && !p.mode?.startsWith('browser-'))
  const enabled=p=>p.enabled!==false && (p.mode!=='byok' || p.enabled===true)
  function fresh(sample,env) {
    const age=Date.now()-sample.at
    return age>=0 && age<60*60*1000 &&
      (!env.mic || !sample.mic || env.mic===sample.mic) &&
      (!env.mic || !sample.micHash || env.micHash===sample.micHash) &&
      (!env.workload || !sample.workload || env.workload===sample.workload) &&
      !(Number.isFinite(env.noise) && Number.isFinite(sample.noise) &&
        Math.abs(Math.log2((env.noise+.0005)/(sample.noise+.0005)))>=2)
  }

  // A dedicated, short-lived capture never connects to the delivery or replay pipeline.
  async function capture(signal,onReady,live) {
    const pcm=new Int16Array(16000*10), floors=[]
    let stream, worklet, timer, released=false, size=0, voiced=0
    const context=new AudioContext({latencyHint:'interactive'})
    const release=()=>{
      if (released) return
      released=true
      clearTimeout(timer)
      if (worklet) {worklet.port.onmessage=null; worklet.disconnect()}
      stream?.getTracks().forEach(track=>track.stop())
      if (context.state!=='closed') context.close().catch(()=>{})
    }
    signal.addEventListener('abort',release,{once:true})
    try {
      const request=(live ? Promise.resolve(new MediaStream([live.clone()])) : navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,
        noiseSuppression:true,autoGainControl:true},video:false})).then(s=>{
        if (released || signal.aborted || context.state==='closed') s.getTracks().forEach(t=>t.stop())
        else stream=s
      })
      // A permission prompt can remain unanswered. Cancellation must still
      // release the dashboard; the request above rejects any late stream.
      await Promise.race([
        Promise.all([request,context.resume(),context.audioWorklet.addModule(new URL('./meter.js',document.baseURI))]),
        new Promise((_,reject)=>signal.addEventListener('abort',reject,{once:true}))
      ])
      signal.throwIfAborted()
      const track=stream.getAudioTracks()[0]
      const mic=track.getSettings?.().deviceId
      worklet=new AudioWorkletNode(context,'capture')
      const source=context.createMediaStreamSource(stream)
      await new Promise((resolve,reject)=>{
        const finish=()=>resolve()
        signal.addEventListener('abort',reject,{once:true})
        track.onended=()=>reject()
        timer=setTimeout(()=>reject(),13000)
        worklet.port.onmessage=({data})=>{
          const frame=new Int16Array(data.frame,8,320)
          pcm.set(frame,size)
          size+=frame.length
          let sum=0
          for (const v of frame) sum+=(v/32768)**2
          const rms=Math.sqrt(sum/frame.length)
          if (rms>.008) voiced++
          floors.push(rms)
          if (size===pcm.length) finish()
        }
        source.connect(worklet)
        worklet.connect(context.destination)
        onReady(finish)
      })
      if (voiced<12 || size<8000) return
      floors.sort((a,b)=>a-b)
      return {pcm:pcm.slice(0,size),mic,noise:floors[Math.floor(floors.length/10)]}
    } finally {
      signal.removeEventListener('abort',release)
      release()
      pcm.fill(0)
    }
  }
  // Normal prior on log latency (one 1.5 s observation), fixed observation
  // variance. A beta prior with fractional successes tracks text accuracy.
  // Discount old evidence so device and network changes can reverse a choice.
  function posterior(points,now=Date.now()){
    let weight=0, logs=0, accuracy=1, total=2, successful=0
    for(const v of points){
      const age=now-v.at
      if(age<0 || age>3600000)continue
      const w=2**(-age/900000)
      weight+=w
      logs+=Math.log(Math.max(1,v.ms))*w
      accuracy+=v.quality*w
      total+=w
      if(v.quality>0)successful+=w
    }
    if(!weight)return
    return {ms:Math.exp((Math.log(1500)+logs)/(1+weight)),quality:accuracy/total,weight,successful}
  }
  function fastest(rows){
    const measured=rows.filter(r=>r.estimate?.successful>0)
    if(!measured.length)return
    const threshold=Math.max(.4,Math.max(...measured.map(r=>r.estimate.quality))-.15)
    return measured.filter(r=>r.estimate.quality>=threshold)
      .sort((a,b)=>a.estimate.ms-b.estimate.ms)[0]?.path.id
  }
  // Native Metal and WebGPU compete for the same local GPU and memory.
  const deviceKey=(p,fallback)=>p.peerId || (p.device==='native'?'browser':p.device) || fallback
  function sampleDevices(rows){
    const groups=new Map()
    for(const row of rows){
      const key=deviceKey(row.path,row.path.mode)
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(row)
    }
    return Array.from(groups.values(),group=>{
      // Random exploration with preference for missing or stale observations.
      const unknown=group.filter(r=>!r.estimate)
      if(unknown.length)return unknown[Math.floor(Math.random()*unknown.length)].path
      const weights=group.map(r=>1/(.2+r.estimate.weight))
      let n=Math.random()*weights.reduce((a,b)=>a+b,0)
      return (group.find((_,i)=>(n-=weights[i])<0)||group[0]).path
    })
  }
  function mount({root,signal,idle,adopt,canProbe=()=>true,current,paths,choose,benchmark,liveTrack=()=>null,canBenchmark=()=>true,environment=()=>({}),onEnvironment}) {
    const rates=new Map(), samples=new Map(), pending=new Map(), trials=new Map(), failures=new Set()
    let armed, message='', closed=false, run, finishCapture, consentKey='', lastMic='', lastNoise
    // The route may contain a private endpoint. Keep only a digest and numeric metrics.
    const resultKey='otoji.asrResults.v1', cacheKeys=new Map(), restored=new Set()
    function digest(id){
      if(!cacheKeys.has(id))cacheKeys.set(id,(async()=>{
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id))
        return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
      })().catch(()=>null))
      return cacheKeys.get(id)
    }
    function readCache(){
      try{
        const data=JSON.parse(localStorage.getItem(resultKey))
        if(Array.isArray(data))return data.filter(r=>r && Number.isFinite(r.at) &&
          r.at<=Date.now() && r.at>Date.now()-30*86400000).slice(0,48)
      }catch{}
      return []
    }
    const micTags=new Map()
    function micTag(id){
      if(!id)return
      if(!micTags.has(id)){
        micTags.set(id,null)
        digest('mic/'+id).then(tag=>{
          micTags.set(id,tag)
          if(!closed)refresh()
        })
      }
      return micTags.get(id)
    }
    function recordRate(id,audioMs,elapsedMs,source){
      const rate=audioMs/elapsedMs
      if(!(audioMs>0 && elapsedMs>0 && rate>0 && Number.isFinite(rate)))return
      const point={at:Date.now(),rate,source,...env()}
      rates.set(id,[...(rates.get(id)||[]),point].slice(-30))
      saveResults(id)
    }
    function speed(mode){
      const route=paths().find(p=>p.mode===mode)
      const points=rates.get(route?.id)?.filter(p=>Date.now()-p.at<30*86400000)
      const latest=points?.at(-1)
      if(!latest)return null
      const visible=points.map(({at,rate,source,workload})=>({at,rate,source,workload}))
      return {...visible.at(-1),points:visible,stale:!fresh(latest,env())}
    }
    function usage(mode,audioMs,elapsedMs){
      const route=paths().find(p=>p.mode===mode)
      if(route)recordRate(route.id,audioMs,elapsedMs,'usage')
    }
    // Incremental timing per utterance: speech start to first nonempty draft,
    // median time between changed drafts, speech end to final and decode
    // throughput, each measured separately. Numbers only, in memory only;
    // a missing measurement stays null and is shown as —.
    const streams=new Map()
    const span=n=>Number.isFinite(n) && n>=0 && n<=TTL ? n : null
    function streaming(mode,metrics){
      const route=paths().find(p=>p.mode===mode)
      if(!route || !metrics)return
      const point={at:Date.now(),firstDraftMs:span(metrics.firstDraftMs),draftGapMs:span(metrics.draftGapMs),
        finalMs:span(metrics.finalMs),drafts:Number.isSafeInteger(metrics.drafts) && metrics.drafts>=0 ? metrics.drafts : null,
        rate:metrics.audioMs>0 && metrics.elapsedMs>0 && Number.isFinite(metrics.audioMs/metrics.elapsedMs) ? metrics.audioMs/metrics.elapsedMs : null}
      if(point.finalMs===null && point.firstDraftMs===null)return
      streams.set(route.id,[...(streams.get(route.id)||[]),point].slice(-30))
      refresh()
    }
    function streamProfile(path){
      const route=typeof path==='string'?paths().find(p=>p.mode===path||p.id===path):path
      const points=(streams.get(route?.id)||[]).filter(p=>Date.now()-p.at<3600000)
      if(!points.length)return null
      const pick=key=>{
        const values=points.map(p=>p[key]).filter(v=>v!==null)
        return values.length?median(values):null
      }
      return {count:points.length,firstDraftMs:pick('firstDraftMs'),draftGapMs:pick('draftGapMs'),finalMs:pick('finalMs'),rate:pick('rate')}
    }
    async function saveResults(id){
      const key=await digest(id)
      if(!key || closed)return
      const metrics=({at,mic,micHash,noise,workload,delay,total,quality,raw,speed,memory,kind,gpuBufferPeakBytes,scoring,basis,sample,clipCount,audioMs,elapsedMs,latencyMs})=>
        ({at,micHash:micHash||micTag(mic),noise,workload,delay,total,quality,raw,speed,memory,kind,gpuBufferPeakBytes,scoring,basis,sample,clipCount,audioMs,elapsedMs,latencyMs})
      const row={key,at:Date.now(),rates:rates.get(id)?.map(({rate,source,...rest})=>({rate,source,...metrics(rest)})),tests:trials.get(id)?.map(metrics),writes:samples.get(id)?.map(metrics)}
      try{localStorage.setItem(resultKey,JSON.stringify([row,...readCache().filter(r=>r.key!==key)].slice(0,48)))}catch{}
    }
    async function restoreResults(id){
      if(restored.has(id))return
      restored.add(id)
      const key=await digest(id)
      if(!key || closed)return
      const row=readCache().find(r=>r.key===key)
      if(!row)return
      const valid=n=>Number.isFinite(n)&&n>=0
      function load(map,values,limit,check){
        if(map.has(id)||!Array.isArray(values))return
        const rows=values.slice(-limit).filter(v=>v && valid(v.at) && v.at<=Date.now() && check(v))
        if(rows.length)map.set(id,rows)
      }
      load(rates,row.rates,30,v=>valid(v.rate)&&v.rate>0&&['test','usage','probe'].includes(v.source))
      load(trials,row.tests,5,v=>v.scoring===2&&valid(v.speed)&&valid(v.raw)&&v.raw<=1&&valid(v.quality)&&v.quality<=1 &&
        typeof v.sample==='string'&&typeof v.basis==='string'&&(!v.memory||valid(v.memory)&&typeof v.kind==='string'))
      load(samples,row.writes,31,v=>valid(v.total)&&valid(v.delay)&&v.total>=v.delay)
      refresh()
    }
    function env() {
      const {mic,noise,workload}=environment()||{}
      return {mic:mic||lastMic,micHash:micTag(mic||lastMic),noise:Number.isFinite(noise)?noise:lastNoise,workload}
    }
    const matrix=()=>paths().filter(enabled)
    const eligible=()=>matrix().filter(p=>p.safe!==false)
    const key=list=>JSON.stringify(list.filter(remote).map(p=>[p.id,p.label]))
    const ratio=(audio,elapsed)=>elapsed>0 && audio>0?(audio/elapsed).toFixed(2)+'×':'—'
    function add(parent,tag,text='') {
      const node = document.createElement(tag)
      node.textContent = text
      parent.appendChild(node)
      return node
    }
    root.replaceChildren()
    root.setAttribute('data-no-reading','')
    root.setAttribute('data-no-dictation','')
    const toggle = add(root,'button',benchmark?'测试已启用模型':'测试延迟')
    toggle.type = 'button'
    const modal=!!benchmark && typeof HTMLDialogElement!=='undefined'
    const panel = add(root,modal?'dialog':'div')
    if(modal){
      panel.id='asr-benchmark'
      panel.setAttribute('aria-labelledby','benchmark-heading')
      const header=add(panel,'div')
      header.className='line'
      add(header,'h2','识别模型测试').id='benchmark-heading'
      const close=add(header,'button','关闭')
      close.type='button'
      close.onclick=()=>panel.close()
      toggle.setAttribute('aria-haspopup','dialog')
      panel.onclose=()=>{
        stopPreview()
        demoConsent.checked=false
        run?.abort()
        panel.hidden=true
        consent.checked=false
        consentKey=''
        toggle.setAttribute('aria-expanded','false')
      }
    }
    panel.hidden = true
    panel.style.overflowX = 'auto'
    const note = add(panel,'p')
    note.setAttribute('role','status')
    const setting='otoji.smartASR.v1'
    let smart, info, timer, probe, status='', snapshot='', tickBusy=false
    const observations=new Map()
    const enabledSmart=()=>!!smart?.checked
    const statsKey=path=>setting+'.score2.'+(path.browser?'browser.':'host.')+path.mode
    function historyFor(path){
      if(!observations.has(path.id)){
        let values=[]
        if(path.mode!=='byok'){
          try{
            const rows=JSON.parse(localStorage.getItem(statsKey(path)))
            if(Array.isArray(rows))values=rows.slice(-32).filter(v=>v && Number.isFinite(v.at) &&
              Number.isFinite(v.ms) && v.ms>0 && Number.isFinite(v.quality) && v.quality>=0 && v.quality<=1)
          }catch{}
        }
        observations.set(path.id,values)
      }
      return observations.get(path.id)
    }
    const observe=(path,elapsed,quality,duration)=>{
      // Standardize to four seconds. Persist no audio, transcripts, device IDs or API URLs.
      const history=historyFor(path)
      history.push({...env(),at:Date.now(),ms:elapsed*4/Math.max(.5,duration),quality})
      if(history.length>32)history.shift()
      if(path.mode!=='byok'){
        try{localStorage.setItem(statsKey(path),JSON.stringify(history.map(({at,ms,quality,workload})=>({at,ms,quality,workload}))))}catch{}
      }
    }
    function estimates(list){
      const context=env()
      const rows=list.map(path=>({path,estimate:posterior(historyFor(path).filter(v=>fresh(v,context))),
        actual:live(samples,path.id,context)}))
      // A user-visible write includes segmentation and polishing, while a probe
      // includes model preparation. Only mix the two when all contenders have writes.
      const measured=rows.filter(r=>r.estimate)
      if(measured.length && measured.every(r=>r.actual.length>=2)){
        for(const row of measured){
          const weight=Math.min(.85,row.actual.length/(row.actual.length+2))
          row.estimate.ms=weight*median(row.actual.map(v=>v.delay))+(1-weight)*row.estimate.ms
        }
      }
      return rows
    }
    function recommend(ids){
      if(!enabledSmart())return
      const list=eligible().filter(p=>ids.includes(p.id))
      if(list.length<2)return
      return fastest(estimates(list))
    }
    // Passive measurements remain useful with smart probing disabled. Reading
    // a profile never schedules a benchmark or changes the selected path.
    function profile(path){
      if(typeof path==='string')path=paths().find(p=>p.id===path || p.mode===path)
      const id=path?.id
      if(closed || !id)return {rate:undefined,delay:undefined,quality:undefined,failed:false}
      const context=env()
      const writes=live(samples,id,context)
      const tests=live(trials,id,context)
      const latest=live(rates,id,context).at(-1)
      const estimate=path.mode && (!writes.length || !tests.length)
        ? posterior(historyFor(path).filter(p=>fresh(p,context))) : undefined
      const middle=values=>values.length?median(values):undefined
      const sample=tests.at(-1)
      const rate=latest?.rate ?? (sample?.audioMs>0 && sample.elapsedMs>0
        ? sample.audioMs/sample.elapsedMs : undefined)
      const delay=middle(writes.map(v=>v.delay)) ??
        middle(tests.map(t=>Number.isFinite(t.latencyMs) && t.latencyMs>0?t.latencyMs:t.speed)) ??
        estimate?.ms
      const quality=middle(tests.map(t=>t.quality)) ?? estimate?.quality
      return {rate,delay,quality,failed:failures.has(id)}
    }
    function interrupt(){
      if(probe && !probe.signal.aborted)probe.abort()
    }
    function schedule(delay){
      clearTimeout(timer)
      if(!closed && enabledSmart())timer=setTimeout(tick,delay)
    }
    async function tick(){
      if(closed || !enabledSmart() || tickBusy)return
      tickBusy=true
      let attempted=false
      async function round(){
        if(closed || !enabledSmart() || run || preview || !canBenchmark() || !idle())return
        const list=eligible()
        if(matrix().length<2 || !list.length)return
        const ids=list.map(p=>p.id).join('\n')
        const valid=()=>!closed && enabledSmart() && !run && !preview && canBenchmark() && idle() &&
          eligible().map(p=>p.id).join('\n')===ids
        const controller=probe=new AbortController()
        const signal=controller.signal
        let sample
        try{
          const targets=sampleDevices(estimates(list.filter(p=>canProbe(p))))
          if(!targets.length)return
          const index=Math.floor(Math.random()*window.otojiDemoCommonCount)
          ;[sample]=await window.otojiDemoAudio(String(index))
          if(!valid() || signal.aborted)return
          attempted=true
          status='抽测中 · '+targets.map(p=>p.label).join('、')
          refresh()
          let ok=0
          await Promise.allSettled(targets.map(async path=>{
            const pcm=sample.pcm.slice()
            let worker
            try{
              if(!valid() || signal.aborted || !canProbe(path))return
              const result=await benchmark(path,pcm,signal,adopt && path.browser ? candidate=>{
                if(signal.aborted)return false
                worker=candidate
                return true
              }:undefined)
              if(!valid() || signal.aborted)return
              if(typeof result?.text!=='string' || !Number.isFinite(result.elapsedMs))throw Error()
              const quality=benchmarkQuality(result.text,sample)
              observe(path,result.elapsedMs,quality,sample.pcm.length/16000)
              recordRate(path.id,sample.pcm.length/16,result.elapsedMs,'probe')
              ok++
              if(worker && quality>=.6 && valid()){
                const rows=estimates(list)
                const active=rows.find(r=>r.path.id===current()?.id)
                const next=rows.find(r=>r.path.id===path.id)
                if(active?.path.browser && active.estimate?.weight>=1 && next.estimate?.weight>=1 &&
                  next.estimate.ms<active.estimate.ms*.85 && fastest(rows)===path.id &&
                  adopt(path,worker))worker=undefined
              }
            }catch{
              if(!signal.aborted && valid())observe(path,30000,0,4)
            }finally{worker?.terminate();if(pcm.byteLength)pcm.fill(0)}
          }))
          status=signal.aborted?'抽测已让位给听写或手动测试':'上轮 '+sample.label+' · '+ok+'/'+targets.length+' 成功'
        }finally{
          sample?.pcm.fill(0)
          if(probe===controller)probe=undefined
        }
      }
      try{
        if(navigator.locks?.request)
          await navigator.locks.request('otoji-asr-probe',{ifAvailable:true},lock=>lock&&round())
        else await round()
      }catch{status='暂时无法抽测，稍后重试'}
      finally{
        tickBusy=false
        if(!closed){
          const warming=attempted && estimates(eligible().filter(p=>canProbe(p))).some(row=>!row.estimate)
          schedule(attempted&&!warming?180000+Math.random()*180000:30000)
          refresh()
        }
      }
    }
    if(modal && idle){
      const box=add(panel,'section')
      box.className='smart-routing'
      const label=add(box,'label')
      smart=add(label,'input')
      smart.type='checkbox'
      smart.id='smart-asr'
      smart.autocomplete='off'
      add(label,'strong','智能路由')
      info=add(box,'span')
      info.setAttribute('role','note')
      add(box,'small','首次每 30 秒补测，随后空闲时每 3–6 分钟随机抽测已选模型，每台设备一次。仅用内置真人中英样音，可能下载模型并调用已授权的远端或计费 API。结合实测写入延迟和准确率。浏览器模型空闲时切换，跨设备下次开麦生效。')
      try{smart.checked=localStorage.getItem(setting)==='on'}catch{}
      smart.onchange=event=>{
        if(!event.isTrusted)return
        try{localStorage.setItem(setting,smart.checked?'on':'off')}catch{}
        interrupt()
        schedule(5000)
        refresh()
      }
      function changedNetwork(){
        interrupt()
        for(const p of paths().filter(remote)){
          observations.delete(p.id)
          samples.delete(p.id)
          trials.delete(p.id)
          try{localStorage.removeItem(statsKey(p))}catch{}
        }
        status='网络已变化，等待重新抽测'
        schedule(12000)
        refresh()
      }
      window.addEventListener('online',changedNetwork,{signal})
      navigator.connection?.addEventListener?.('change',changedNetwork,{signal})
      schedule(12000)
    }
    let source, prompt, hint, report, consent, destinations, start, finish, cancel
    const clips=window.otojiDemoClips || []
    const bundles={common:'真人中英',human:'全部真人',synthetic:'全部合成',all:'全部样音'}
    const sizes={common:window.otojiDemoCommonCount,human:8,synthetic:10,all:clips.length}
    let preview, play, testDemo, caption, demoConsent, demoDest, demoKey='', recordingRun=false
    function stopPreview(){
      if(!preview)return
      preview.close().catch(()=>{})
      preview=null
      play.textContent='▶ 试听'
      caption.textContent=clips[source.value]?.reference || ''
    }
    async function listen(){
      interrupt()
      if(preview)return stopPreview()
      const ctx=preview=new AudioContext()
      play.textContent='■ 停止'
      try {
        await ctx.resume()
        if(ctx!==preview)return
        for(const clip of await window.otojiDemoAudio(source.value)){
          if(ctx!==preview)return
          caption.textContent=clip.label+' · '+clip.reference
          const node=ctx.createBufferSource()
          node.buffer=ctx.createBuffer(1,clip.pcm.length,16000)
          node.buffer.copyToChannel(Float32Array.from(clip.pcm,x=>x/32768),0)
          node.connect(ctx.destination)
          await new Promise(resolve=>{
            node.onended=resolve
            ctx.onstatechange=()=>{if(ctx.state==='closed')resolve()}
            node.start()
          })
        }
      } catch {
        if(ctx===preview){message='试听失败，请检查音频输出。';refresh()}
      } finally {
        if(ctx===preview)stopPreview()
      }
    }
    if (benchmark) {
      hint=add(panel,'p')
      prompt=add(panel,'strong',reference)
      add(panel,'small','不同设备并行，同一设备依次测试。可能下载模型。建议选多段真人样音，单段结果仅供参考。')
      add(panel,'small','速度＝音频时长 ÷ 含准备的总耗时，1× 为实时。延迟为模型就绪后提交音频到返回结果的中位数。页面 JS 堆不含完整 WASM 和显存，服务进程为共享占用。')
      const label=add(panel,'label')
      label.style.display='block'
      consent=add(label,'input')
      consent.type='checkbox'
      destinations=add(label,'span')
      consent.onchange=event=>{
        if (event && !event.isTrusted) consent.checked=false
        consentKey=consent.checked?key(eligible()):''
      }
      const controls=add(panel,'div')
      start=add(controls,'button','录音并测试')
      finish=add(controls,'button','结束录音')
      cancel=add(controls,'button','取消')
      for(const btn of [start,finish,cancel]) btn.type='button'
      const row=add(panel,'section')
      row.className='sample-row'
      source=add(row,'select')
      source.setAttribute('aria-label','选择样音')
      for(const [key,label] of Object.entries(bundles))
        add(source,'option',label+' · '+sizes[key]+' 段').value=key
      clips.forEach(({label},i)=>{add(source,'option',(label.startsWith('真人')?'':'合成 · ')+label).value=String(i)})
      const sampleKey='otoji.asr.demo.v2'
      try {
        const saved=localStorage.getItem(sampleKey)
        if(saved && Array.from(source.options).some(o=>o.value===saved))source.value=saved
      } catch {}
      play=add(row,'button','▶ 试听')
      play.type='button'
      play.onclick=listen
      testDemo=add(row,'button','测试样音')
      testDemo.type='button'
      testDemo.onclick=e=>{if(e.isTrusted)return testAll(true)}
      caption=add(panel,'p')
      caption.textContent=clips[source.value]?.reference || ''
      const credit=add(panel,'small','真人录音和逐字稿来自 ')
      const dataset=add(credit,'a','Google FLEURS')
      dataset.href='https://huggingface.co/datasets/google/fleurs'
      const license=add(credit,'a','CC BY 4.0')
      license.href='https://creativecommons.org/licenses/by/4.0/'
      for(const link of [dataset,license]){
        link.target='_blank'
        link.rel='noopener noreferrer'
        link.style.marginRight='5px'
      }
      add(credit,'span','已调整响度并转为 MP3。SenseVoice 支持中、英、日、韩、粤语。')
      source.onchange=()=>{
        try {localStorage.setItem(sampleKey,source.value)} catch {}
        stopPreview()
        caption.textContent=clips[source.value]?.reference || ''
        demoConsent.checked=false
        message=''
        refresh()
      }
      const labelDemo=add(panel,'label')
      labelDemo.style.display='block'
      demoConsent=add(labelDemo,'input')
      demoConsent.type='checkbox'
      demoDest=add(labelDemo,'span')
      demoConsent.onchange=e=>{
        if(!e.isTrusted)demoConsent.checked=false
        demoKey=demoConsent.checked?key(eligible()):''
      }
      report=add(panel,'details')
      report.hidden=true
      start.onclick=event=>{if (!event || event.isTrusted) return testAll()}
      finish.onclick=()=>finishCapture?.()
      cancel.onclick=()=>run?.abort()
    } else add(panel,'p','用同一句话逐条实测。只统计成功写入，润稿路径等待润稿完成。')
    const table = add(modal ? add(panel,'div') : panel,'table')
    const header = add(add(table,'thead'),'tr')
    const body = add(table,'tbody')
    // Sorting only moves rendered rows. Keep recommendation inputs, test order,
    // selected path and consent bound to the original matrix.
    const rows=[],controls=[]
    let sortKey,descending=false
    function orderRows(){
      if(!sortKey)return
      const ordered=rows.slice().sort((a,b)=>{
        const x=a[sortKey],y=b[sortKey]
        if(x==null || y==null)return Number(x==null)-Number(y==null)
        const cmp=typeof x==='number'?x-y:x.localeCompare(y,'zh',{numeric:true})
        return descending?-cmp:cmp
      })
      body.replaceChildren()
      for(const row of ordered)body.appendChild(row.tr)
    }
    function reflectSort(){
      for(const th of header.children)th.removeAttribute('aria-sort')
      for(const {th,button,key,label,high} of controls){
        const active=key===sortKey
        if(active)th.setAttribute('aria-sort',descending?'descending':'ascending')
        button.textContent=label+(active?(descending?' ↓':' ↑'):' ↕')
        button.title='按'+label+((active?!descending:high)?'降序':'升序')+'排列'
        button.setAttribute('aria-label',button.title+(active?(descending?'，当前降序':'，当前升序'):''))
      }
    }
    function column(...metrics){
      const th=add(header,'th')
      th.scope='col'
      for(const [key,label,high=false] of metrics){
        const button=add(th,'button')
        button.type='button'
        button.style.cssText='font:inherit;color:inherit;border:0;margin:0;padding:3px 2px;white-space:nowrap'
        controls.push({th,button,key,label,high})
        button.onclick=()=>{
          descending=sortKey===key?!descending:high
          sortKey=key
          reflectSort()
          orderRows()
        }
      }
    }
    column(['label','路径'])
    column(['count','写入次数',true])
    column(['delay','说完→输出'])
    column(['total','开口→输出'])
    if(benchmark){
      column(['quality','字准确率',true])
      column(['speed','耗时'],['rate','倍速',true],['latency','延迟'])
      column(['memory','内存'],['gpu','显存'])
      column(['status','状态'])
    }else column(['status','操作'])
    reflectSort()
    add(panel,'small','写入耗时取最近 31 次成功输出的中位数，含已启用的润稿，缺少写入事件时使用回执。只保留当前页最近一小时、环境相近的测量。')
    if (benchmark) add(panel,'small',' 同组样音按句平均，取最近 5 次中位数。字准确率忽略标点、空格、大小写，中文繁简等价，统一编号、时间和金额的中文数字写法。悬停查看原始分。内存按来源标注，— 表示不可测。显存按本次 WebGPU 缓冲区分配峰值估算，实际占用可能不同。测试指标仅缓存在本机，保留 30 天。超过 1 小时或环境明显变化后需重测。')
    function live(map,id,context) {
      return (map.get(id)||[]).filter(s=>fresh(s,context))
    }
    function best(ids,preview=false) {
      if (closed) return
      const context=env()
      const candidates=eligible().filter(p=>ids.includes(p.id) && !failures.has(p.id))
      if (!candidates.length) return
      const scores=candidates.map(p=>{
        const values=live(samples,p.id,context)
        const tests=live(trials,p.id,context)
        return {id:p.id,covered:tests.some(t=>t.clipCount>=2),sample:tests.at(-1)?.sample,delay:values.length?median(values.map(v=>v.delay)):undefined,
          quality:tests.length?median(tests.map(t=>t.quality)):undefined,
          speed:tests.length?median(tests.map(t=>t.speed)):undefined,memory:tests.at(-1)?.memory,
          kind:tests.at(-1)?.kind}
      })
      if (scores.every(s=>s.quality!==undefined && s.sample===scores[0].sample)) {
        if(!preview && !scores.every(s=>s.covered || s.delay!==undefined))return
        const compareMemory=scores.every(s=>s.memory && s.kind!=='页面 JS 堆' && s.kind===scores[0].kind)
        const useWrites=scores.every(s=>s.delay!==undefined)
        scores.sort((a,b)=>b.quality-a.quality || (useWrites?a.delay-b.delay:a.speed-b.speed) ||
          (compareMemory?a.memory-b.memory:0))
        return scores[0].quality>0?scores[0].id:undefined
      }
      if (scores.some(s=>s.delay===undefined)) return
      return scores.sort((a,b)=>a.delay-b.delay)[0].id
    }
    function arm(path) {
      if (closed) return
      const active = current()
      if (active && active.id !== path.id) {
        message = '请先停止当前听写，再选择其他路径。'
      } else if (!active && !choose(path.id)) {
        message = '当前无法选择此路径，请检查配置。'
      } else {
        armed = {id:path.id,at:Date.now()}
        message = path.label + (active ? '：请说一句话并等待写入。' : '：请手动开启麦克风，再说一句话。')
      }
      refresh()
    }
    async function testAll(demo=false) {
      if (closed || run || !canBenchmark()) return
      const available=eligible()
      const approved=key(available)
      const authorized=demo ? demoConsent.checked && demoKey===approved : consent.checked && consentKey===approved
      const list=available.filter(p=>!remote(p)||authorized)
      const skipped=available.length-list.length
      if (!list.length) {
        message=skipped?'请授权远端测试，或启用本地模型。':'没有可测试的模型。'
        refresh()
        return
      }
      interrupt()
      const controller=run=new AbortController()
      consent.checked=false
      consentKey=''
      stopPreview()
      demoConsent.checked=false
      recordingRun=!demo
      message=demo?'正在解码样音…':'正在准备麦克风…'
      report.replaceChildren()
      report.hidden=true
      refresh()
      let clips=[]
      try {
        if(demo) clips=await window.otojiDemoAudio(source.value)
        else {
          const recording=await capture(controller.signal,finish=>{
            finishCapture=finish
            message='正在录音，请朗读参考句。'
            refresh()
          },liveTrack())
          finishCapture=undefined
          controller.signal.throwIfAborted()
          if (!recording) { message='没有检测到足够的语音，请靠近麦克风重试。'; return }
          lastMic=recording.mic
          lastNoise=recording.noise
          onEnvironment?.({mic:lastMic,noise:lastNoise})
          clips=[{...recording,label:'录音',reference}]
        }
        controller.signal.throwIfAborted()
        report.hidden=false
        const basis=demo?(bundles[source.value]||clips[0].label):'我的声音'
        add(report,'summary',basis+' · '+clips.length+' 段 · 查看逐句原文和评分')
        const groups=new Map()
        for(const p of list){
          const device=deviceKey(p,'default')
          if(!groups.has(device)) groups.set(device,[])
          groups.get(device).push(p)
        }
        let completed=0, count=0, changed=false
        const check=p=>{
          controller.signal.throwIfAborted()
          const allowed=eligible()
          if (!canBenchmark() || !allowed.some(item=>item.id===p.id && remote(item)===remote(p)) || (remote(p) && key(allowed)!==approved)) {
            changed=true
            controller.abort()
            controller.signal.throwIfAborted()
          }
        }
        const jobs=Array.from(groups.values(),async group=>{
          for(const p of group){
            const scores=[]
            for(const clip of clips){
              check(p)
              message='正在测试 '+(++count)+' / '+(list.length*clips.length)+' · '+p.label+' · '+clip.label
              refresh()
              const copy=clip.pcm.slice()
              try {
                const begin=performance.now()
                const result=await benchmark(p,copy,controller.signal)
                const elapsed=performance.now()-begin
                check(p)
                if(typeof result?.text!=='string')throw Error()
                const speed=Number.isFinite(result.elapsedMs)&&result.elapsedMs>=0?result.elapsedMs:elapsed
                const reported=Number.isFinite(result.memoryBytes)&&result.memoryBytes>0
                const memory=reported?result.memoryBytes:p.browser?performance.memory?.usedJSHeapSize:undefined
                const kind=reported?result.memoryKind||'实测':'页面 JS 堆'
                const raw=accuracy(result.text,clip.reference)
                const quality=benchmarkQuality(result.text,clip)
                const delta=quality===raw?'':'（原始 '+Math.round(raw*100)+'%）'
                const latencyMs=Number.isFinite(result.latencyMs)&&result.latencyMs>0?result.latencyMs:speed
                const audioMs=clip.pcm.length/16
                const gpuBufferPeakBytes=p.browser && Number.isSafeInteger(result.gpuBufferPeakBytes) &&
                  result.gpuBufferPeakBytes>0 ? result.gpuBufferPeakBytes : undefined
                scores.push({audioMs,latencyMs,quality,raw,speed,memory,kind,gpuBufferPeakBytes})
                add(report,'p',p.label+' · '+clip.label+' · '+Math.round(quality*100)+'%'+delta+' · 音频 '+ms(audioMs)+' · 总耗时 '+ms(speed)+' · 延迟 '+ms(latencyMs)+' · '+ratio(audioMs,speed)+' ｜ '+clip.reference+' → '+result.text.slice(0,512))
              } catch {
                controller.signal.throwIfAborted()
                add(report,'p',p.label+' · '+clip.label+' · 测试失败')
              } finally {
                if(copy.byteLength) copy.fill(0)
              }
            }
            if(scores.length!==clips.length){
              failures.add(p.id)
              trials.delete(p.id)
              continue
            }
            const sample=demo?source.value:'mic'
            const values=(trials.get(p.id)||[]).filter(v=>v.sample===sample)
            const peak=scores.reduce((a,b)=>(a.memory||0)>(b.memory||0)?a:b)
            const gpuBufferPeakBytes=Math.max(...scores.map(r=>r.gpuBufferPeakBytes||0))||undefined
            const audioMs=scores.reduce((n,r)=>n+r.audioMs,0)
            const elapsedMs=scores.reduce((n,r)=>n+r.speed,0)
            values.push({...env(),at:Date.now(),scoring:2,sample,basis,clipCount:scores.length,audioMs,elapsedMs,latencyMs:median(scores.map(r=>r.latencyMs)),raw:scores.reduce((n,r)=>n+r.raw,0)/scores.length,quality:scores.reduce((n,r)=>n+r.quality,0)/scores.length,
              speed:median(scores.map(r=>r.speed)),memory:peak.memory,kind:peak.kind,gpuBufferPeakBytes})
            trials.set(p.id,values.slice(-5))
            if(elapsedMs>0)recordRate(p.id,audioMs,elapsedMs,'test')
            else saveResults(p.id)
            failures.delete(p.id)
            completed++
            refresh()
          }
        })
        const settled=await Promise.allSettled(jobs)
        if(changed){message='配置已改变，测试已停止。';return}
        controller.signal.throwIfAborted()
        if(settled.some(r=>r.status==='rejected'))throw Error()
        message='已完成 '+completed+' / '+list.length+' 条路径。'+(skipped?'未授权，跳过 '+skipped+' 条远端路径。':'')
      } catch {
        message=controller.signal.aborted?'已取消测试。':demo?'样音测试无法完成。':'无法录音，请检查麦克风权限。'
      } finally {
        for(const clip of clips)clip.pcm.fill(0)
        finishCapture=run=undefined
        refresh()
      }
    }
    function refresh() {
      if (closed) return
      toggle.disabled=!!run
      const active=current(), context=env(), list=matrix()
      if(benchmark)for(const path of paths())restoreResults(path.id)
      if (benchmark) {
        const available=list.filter(p=>p.safe!==false)
        const remotePaths=available.filter(remote)
        if (key(available)!==consentKey) consent.checked=false
        consent.disabled=!!run
        consent.hidden=destinations.hidden=!remotePaths.length
        source.disabled=play.disabled=!!run
        testDemo.disabled=!canBenchmark() || !available.length || !!run
        if(key(available)!==demoKey)demoConsent.checked=false
        demoConsent.disabled=!!run
        demoConsent.hidden=demoDest.hidden=!remotePaths.length
        hint.textContent='请朗读下句，最长 10 秒。'+(liveTrack()?'听写继续，朗读和外放的试听内容都可能被写入或发送，建议戴耳机。':'测试录音不存档，不写入聊天框。')
        const optional=available.length>remotePaths.length?'不勾选只测本地。':''
        const hosts=remotePaths.map(p=>p.label).join('、')
        destinations.textContent='同意将这次录音发给 '+hosts+'。服务商可能留存录音并收费。'+optional
        demoDest.textContent='同意将所选样音（'+(sizes[source.value]||1)+' 段）发给 '+hosts+'，可能收费。'+optional
        start.hidden=!!run
        start.disabled=!canBenchmark() || !available.length
        finish.hidden=!finishCapture
        cancel.hidden=!run
      }
      note.textContent=message || (benchmark ? (canBenchmark()?'仅测试当前启用的识别路径。':'请等待声纹登记完成。') :
        '测试不会自动开启麦克风或切换正在使用的路径。')
      body.replaceChildren()
      rows.length=0
      const ids=list.map(p=>p.id)
      const route=recommend(ids)
      const winner=enabledSmart()?route:(benchmark?best(ids):undefined)
      const provisional=benchmark && !winner && !enabledSmart()?best(ids,true):undefined
      if(smart){
        const state=JSON.stringify(ids)
        if(snapshot!==state){if(snapshot && enabledSmart())schedule(12000);snapshot=state;interrupt();status=''}
        const selected=list.find(p=>p.id===route)
        info.textContent=!enabledSmart()?'已关闭':list.length<2?'请勾选至少两个模型':
          [selected?(active?.id===selected.id?'当前最优 ':'优先 ')+selected.label:'等待空闲抽测',status].filter(Boolean).join(' · ')
      }
      for (const path of list) {
        const tr=add(body,'tr')
        add(tr,'td',path.label)
        const currentWrites=live(samples,path.id,context)
        const values=currentWrites.length?currentWrites:samples.get(path.id)||[]
        const row={tr,label:path.label,count:values.length}
        rows.push(row)
        add(tr,'td',String(values.length)+(values.length && !currentWrites.length?' · 历史':''))
        let totalCell
        for (const k of ['delay','total']){
          row[k]=values.length?median(values.map(v=>v[k])):undefined
          totalCell=add(tr,'td',values.length ? ms(row[k]) : '—')
        }
        const timing=streamProfile(path)
        if(timing){
          const show=n=>n===null?'—':ms(n)
          const detail=add(totalCell,'small','首稿 '+show(timing.firstDraftMs)+' · 稿间 '+show(timing.draftGapMs)+
            ' · 尾延 '+show(timing.finalMs)+' · '+(timing.rate===null?'—':ratio(timing.rate,1)))
          detail.style.display='block'
          detail.title='近一小时 '+timing.count+' 句中位数：开口到首个非空草稿、相邻变化草稿间隔、说完到定稿、识别倍速。— 表示未测到。'
        }
        if (benchmark) {
          const recent=live(trials,path.id,context)
          const records=recent.length?recent:trials.get(path.id)||[]
          const last=records.at(-1)
          row.quality=last?median(records.map(r=>r.quality)):undefined
          row.speed=last?.speed
          row.memory=last?.memory||undefined
          const score=add(tr,'td',last ? Math.round(100*row.quality)+'%' : '—')
          if(last)score.title=last.basis+' · 原始字准确率 '+Math.round(100*median(records.map(r=>r.raw)))+'%'
          const duration=add(tr,'td',last ? ms(last.speed) : '—')
          if(last?.audioMs>0 && last?.elapsedMs>0 && Number.isFinite(last.latencyMs)){
            row.rate=last.audioMs/last.elapsedMs
            row.latency=last.latencyMs
            const detail=add(duration,'small',ratio(last.audioMs,last.elapsedMs)+' · 延迟 '+ms(last.latencyMs))
            detail.style.display='block'
            add(duration,'small',last.clipCount+' 段 · '+ms(last.audioMs)+' 音频').style.display='block'
            duration.title='上次测试每段中位耗时 · 总耗时 '+ms(last.elapsedMs)
          }
          const memoryCell=add(tr,'td',last?.memory ? last.kind+' '+Math.ceil(last.memory/1048576)+' MiB' : '—')
          const gpu=last?.gpuBufferPeakBytes
          const measured=path.browser && Number.isSafeInteger(gpu) && gpu>0
          if(measured)row.gpu=gpu
          const gpuCell=add(memoryCell,'small',measured?'显存峰值约 '+Math.ceil(gpu/1048576)+' MiB':'显存未知')
          gpuCell.style.display='block'
          gpuCell.title=measured?'按测试工作线程创建和显式销毁的 WebGPU 缓冲区估算，未计纹理、驱动开销和隐式回收。':'此路径暂无可观测的 WebGPU 缓冲区数据。'
          const estimate=enabledSmart()?posterior(historyFor(path).filter(v=>fresh(v,context))):null
          const state=add(tr,'td',path.safe===false?(path.unavailableReason||'暂不可用'):failures.has(path.id)?'测试失败':
            last && !recent.length?'历史 · 需重测':path.id===winner?'推荐':path.id===provisional?'单段领先':last?'已测试':'待测试')
          row.status=state.textContent
          if(last){
            const time=add(state,'small',new Intl.DateTimeFormat(undefined,{dateStyle:'short',timeStyle:'short'}).format(last.at))
            time.style.display='block'
          }
          if(estimate){
            const detail=add(state,'small','估计 '+ms(estimate.ms))
            detail.style.display='block'
            detail.title='按 4 秒语音折算，包含模型准备时间 · 估计字准确率 '+Math.round(100*estimate.quality)+'%'
          }
          continue
        }
        const selected=active?.id===path.id
        const button=add(add(tr,'td'),'button',armed?.id===path.id ? '等待写入' :
          selected ? '测试下一句' : '选择测试')
        button.type='button'
        row.status=button.textContent
        button.disabled=!!active && !selected
        button.onclick=()=>arm(path)
      }
      orderRows()
    }
    toggle.onclick = () => {
      if (closed) return
      if (run) return
      panel.hidden = !panel.hidden
      toggle.setAttribute('aria-expanded',String(!panel.hidden))
      if (!panel.hidden) {if(modal)panel.showModal(); refresh()}
    }
    toggle.setAttribute('aria-expanded','false')

    function slot(target,now) {
      if (closed || typeof target !== 'string' || !target || target.length > 128) return
      const active = current()
      if (!active) return
      for (const [id,row] of pending) if (now-row.at > TTL) pending.delete(id)
      let row = pending.get(target)
      if (row && row.id !== active.id) return
      if (!row) {
        if (pending.size >= 128) pending.delete(pending.keys().next().value)
        row = {id:active.id,polish:!!active.polish}
        pending.set(target,row)
      }
      row.at = now
      return row
    }
    function complete(row) {
      if (!row.end || !row.write || (row.polish && !row.finish)) return
      const output = Math.max(row.write,row.finish || 0)
      const delay = output - row.end, total = output - row.start
      if (delay < 0 || delay > TTL) return
      const values = samples.get(row.id) || []
      values.push({...env(),at:Date.now(),delay,total})
      failures.delete(row.id)
      if (values.length > 31) values.shift()
      samples.set(row.id,values)
      saveResults(row.id)
      if (armed?.id === row.id && row.end >= armed.at) {
        message = '本次说完到输出 ' + ms(delay) + '，开口到输出 ' + ms(total) + '。'
        armed = undefined
      }
      row.end = row.start = row.write = row.finish = undefined
      refresh()
    }
    function record(target,kind) {
      const now = Date.now(), row = slot(target,now)
      if (!row || (kind === 'finish' && !row.polish)) return
      row[kind] ??= now
      complete(row)
    }
    function delivered(event) {
      let data
      try { data = JSON.parse(event.detail) } catch { return }
      if (!data?.clear) record(data?.target,'write')
    }
    function log(msg) {
      if (!msg || ['edited','cancelled','no-target','paused','sensitive'].includes(msg.reason)) return
      const now = Date.now()
      const {speechStart:start,speechEnd:end,recognizedAt:recognized,finalized} = msg
      if (![start,end,recognized].every(Number.isFinite) || start <= 0 || start >= end ||
          recognized < end || recognized > now || now-end > TTL ||
          (finalized !== undefined && (!Number.isSafeInteger(finalized) || finalized < 1 ||
            finalized < msg.sentences?.length))) return
      const row = slot(msg.target,now)
      if (!row) return
      // Each finalized prefix contributes at most one observation. A newer
      // prefix supersedes a missed one; never reuse an earlier write.
      const count = finalized ?? recognized
      if (row.count > count) return
      if (row.count !== count) {
        row.count = count
        row.start = start
        row.end = end
        if (row.write < recognized) row.write = undefined
        if (row.finish < recognized) row.finish = undefined
      }
      if (!row.end) return
      if (msg.reason === 'written' && msg.delivered &&
          (!msg.text || msg.text === msg.delivered)) row.write ??= now
      complete(row)
    }
    function stop() {
      if(recordingRun)run?.abort()
      pending.clear()
      armed = undefined
      message = ''
      refresh()
    }
    function dispose() {
      closed = true
      if(timer)clearTimeout(timer)
      interrupt()
      stopPreview()
      run?.abort()
      trials.clear()
      failures.clear()
      pending.clear()
      samples.clear()
      document.removeEventListener('tab-dictation:delivered',delivered)
      toggle.onclick = null
    }
    document.addEventListener('tab-dictation:delivered',delivered)
    if (signal?.aborted) dispose()
    else signal?.addEventListener('abort',dispose,{once:true})
    refresh()
    return {log,speed,usage,streaming,streamProfile,profile,recommend,interrupt,busy:()=>!!run,polished:target=>record(target,'finish'),best,refresh,stop}
  }
  window.TabDictationLatency = {mount,benchmarkQuality,accuracy}
})()

/* OpenCC https://github.com/BYVoid/OpenCC — modified dictionary subset
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

*/
