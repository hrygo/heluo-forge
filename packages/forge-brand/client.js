/**
 * `@heluo/forge-brand` — Browser 单文件客户端插件（CORP-DSH-DESIGN-006）。
 *
 * 做两件事：
 *   1. 品牌位：在侧栏品牌标、品牌名与首页品牌位三个 single 槽显示小原办公主图标与名称。
 *      走宿主的正式插槽（`ctx.slots`），不扫描、不改写宿主组件渲染出来的节点。
 *   2. 页面身份：把文档标题、图标链接与 Web 应用清单接到小原办公身份上，卸载时原样还原。
 *
 * 严格约束：单文件、零相对 ESM import/export、无构建步骤，只 `require('react')` 取宿主 React。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-brand',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // §1 品牌常量
    const PLUGIN_ID = '@heluo/forge-brand';
    const STYLE_ID = 'heluo-forge-brand-style';
    const BRANDED_ATTR = 'data-heluo-branded';
    const PRODUCT_NAME_STEM = '小原';
    const PRODUCT_NAME_SUFFIX = '办公';
    const PRODUCT_NAME = PRODUCT_NAME_STEM + PRODUCT_NAME_SUFFIX;
    const DEEPSEEK_RE = /deepseek\s*harness/i;

    // 小原办公产品主图标取自品牌资产 sizes/app-icon-192.png，内联以便离线显示。
    const PRODUCT_ICON = Object.freeze({
      type: 'image/png',
      sizes: '192x192',
      src: 'data:image/png;base64,' + [
        'iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAYAAABS3GwHAACJ+klEQVR42uz9d7xm113fi7+/a62999NOnTNdGo16s2TLkivB2AYMCSSAgwUhQNpNITc3Nz2Q',
        '3GCURspNwivJL4QQ8guhy5CEjjHgAraxLTfZsnofTT/9aXvvtdb3/rH285znzIwsucga2bNfr+OxZk59zirf7+f7KXDpufRcei49l55Lz6Xn0vMV98hL4ZtU',
        'VfkhkJvfgdy399zv+T2Xfosv6vPGXf918xn0vrehPwQqInppA3zuy13ergjvwdx8Br3zTgmXFtlL97n7brX37UV4I/EuQeHi2hRysSz6t92NuWnve+SuN73J',
        'n/uv/+Fdm3vWV8eX1TFeFlQPawwrgllCtIiRXOSlcZN9uT2qqDFUqlJCXBdjzxoxJ230T83Nzx/7O39i/uy5H/P2d7/bfebMG/UddxIvhs3woi6ct79dDW98',
        'j5ld9Kpq/vkvnnrZ2PNaNL5OkFszx9FW4Zbneh26nYIiMxSZYA0YeakUcl+OOwCiQohQ1kpZRwajiu3tAeNxvVEFnojIvdbIBwrLB//Bt++/T2TnRn/7u9/t',
        'eM8b4113SfyK2gBvf7uam29GJuXNPfdo9utPnXm9r8K3GTFf1865+eC+ZVYWHMtdmGtFOrnSymzIHGpM+sbl0sK/WG4CFIgRao+M62CHlbA9NqwN4eym58Sp',
        'NcYln/Gqv5Nl9n/feMOp99/5spdV0zLpPvTF2AjyYi78f/trG1dtDqvvQvU7F+daNx85MMehRdjTiyx0rc8cqGKiIjEikxdaddchdOm5SEoIkZ2DyRjUCGqE',
        'WHvYHAZ3tm84vg5PndxmY3t8vyI/18v0Z//eW/c/+mJtBPkSHRHy9h96j73rrlTq/PD/Pn3baKx/Lc/kzisO7ekd3QuHFqIu9lwQwfiACXHnZJHmO7104L9k',
        'KiOY+d2JgDVgDRGIW8NgnlkX8/hZ5Ylja4Pa8452i3//A9+67+OTjXDn24h8CVCkF3xNve1ute9oTvx/97/PXL9Z8f2Z1e++/uiKu3qv5/CezDuDqSeLnkvl',
        'zZdrmTR5rIHMEn0kHl+r3SOnLQ89seYrrz/bs/UP/51vP/zAdCO8wCigvKBw5rvfY+9605v8/3jnie4TW+77xcjfuP6K5d4NB2oOLecBMHVAou5cn5eer4wb',
        'QjUBGJlN7cOJtcref9Lx4BPrg6j6IzeunPoXd77pZf20CV44xEheqFp/Usf901889Q0+mn97+aGlm245HLhyfx4AW/mduvHSc+lmyBwIhCdOV/bepy1Pn1i7',
        '3xn9m//Pt+9/57lr6qLbAKoqP/RDPyR33XVXnFxbd3/60/n99+/7p0We/d2XX93j1iPGF5mxZd2U9JcW/qXnAhshz9C6juHep4L7xKMDyqr6NzfqmX9w550v',
        'q16Ikki+8NP+7eauu+6Ks/X+v777iSv7dH7qsgPLX/Wqoz5evq+g8qnGN5cW/qXnOTaCMZA74tNnKj7yuDXPnFx/f2GG3/sD337FY29/t7q73iT+YrsB2u98',
        '56dXvvEbb3n6H919/GtyW/zC9Ufm97/2GnyrcK6qLw2sLj2f44ANKDIYl8F/8GF19z+xeSpn9J0/8LbL3/PF3ATyhZ78f/vtP/+GkHV++OjVR6+UVvEHpXS/',
        '+brLl9qvuSYPLnO2Dg2cqYpcqnsuPZ/jbZDg0xjuedTbjz3cr9SP/+w/+o7DP/fF2gRfwIp8u1H9Ib7zb/74zzw+bH9ne+8Khw8s05Mx+7uiVx5ckcv3LXJg',
        'ucfKnjmMBe8v/VIvPZ/7JhCBwhE//eRYPvhQKaEc/MX/587D//WLsQnc5wtxgkT4oXzb6PxTg2Fc6FR6/P5HCYNNkxNlZb7HFQf3stRyzJuSN95xLS97+fW7',
        '8OBLz6XnOU/o5oge15ibr2ipcxLf/4D98X989zP84JvkC94En+cGEP2ar3m7E5HqW//+T51o2dL0WkXI57p2ULRBlZP9EY9/6hiqkU495OyZTVrtghtuOkpV',
        'XSqHLj2f+0YY18gNhwuMSHjvfd0f/8c//1T/B98kP/+FbALD58nxfu977/L/8jfWvuaVL/+qt7WHGzFsbxgbKlrO0S5aLC4t05pfYkzBgA6ntgz3338MX+t0',
        'W+ult0tvn8ObCIxq5NpDuXnd9e0oWed//JOff+oNd71J/NvuVvsl2QBvf7uaO++U8C/ufuZINdZ33HTl8vyVB+bFGStWDaKCeg/R02nl5HlOFZXBOLKxUTHY',
        'HiEm0WgvPZeez/cmuPlIzu3XzmXBtn7xR37lmSPvuFPC29+u5oXdAKpy883IPapZv+bu6y6f3/tHbpkLK3sXZDwaISKptFHQGHHG0ioK1GWcGo04tbbF6pl1',
        'rJnh0F56u/T2Ob4JUNaYV16Vh5uOLu1dHcgv3HOPZjffjKAqL9gGuBvMnXdK+OWfPfbDV1y+/zWvvhJf5MZecWQv3tcJ6iRBnqbBmPI8R/OcNe/ZqgP9wfjS',
        'OODS80VBh2LEvuZq8UcO73vtLz947IfvvFPC3Z/jmjafS91/p0j4Z+84+bXdubm//aor1bcK52oPr7zxGhZ7PXwMGA24hrssouQZtDo5IxE2a+X4U6epywiy',
        'e2Nfei49n2sp5CO0cutedaX67tzc377rHce+9k6RcPfn0A+Y51v63Pc29H+880S39PFHb72yw6FlZ0qvRIXDexZYKByhrnEacKTFbwgYU5M5JUThydUtTq2N',
        'WDu5istkdpJMVCU0f8ZGahcv3faX3p6jKR57OLTszK1XdvDe/OiP3aOd+96GPt9S6HltgLvfgblLJD686n/gisv2XXvL5dZXHmMk6UEX5gqWWxGqCgHEgsUk',
        'OZcYMmuxWca2Zjzlcz795CpbmyXeB1SVzAl5JhSZkGWCs2DtDm8oTjeGotO3S6fgpSetkcpjbrnc+qOX7bv2mQeP/cBdIvHudzy/tf2cu+TtquYu0H/1v05f',
        'NY7yqW+4fbG4Yl8mVZ363ahKkQs//nPv4zc/fIyi20GtoQpQxUgwBg+sbY0A5Yq9cxxYbLHUyVjpdTi0vMDexYxWBr1WTqtwLMx1KDJHnmVkzpLn6Rud8Mh1',
        'ckM0qrELF1FyiXH6FdQP5Bn65Ola33nPRtmyesvf+7Z9j70d5C757BTq5xyE3fwOhDslbv3003fdcv3h9hX7xFc1bnZxicAtN1zOb9/zBCMfKYxDNCII0jTE',
        'c50W49rz1Kl1njqTZgG5Ebp5TjtTCqN0ioJep2CxldNyhqKds2/PHEf2L1M4aDnD0nyHTu5oFY52kZFlNl1F7NYL68wG0ZkNIufuf3kJOoVdes7rB6oauWJf',
        'Fq6/cqV974PHfwiR77n57ueGRd1znf53CvFf/9KJl9XivuO6/SHG6Nyu8kMTx+eqy/fSciNWNw0L8znWGQyRgKJRsSjdwiHFAkE9gUgIke0Q2SwD0Xt8GCIi',
        '2OAQlKAlWW7ptDtkztArMlbmu8zlll7bstRzHNgzz1KnRScTluY6LM53m1vD0WkVWCsYk24DPdfJQHfQ2FkW4qUN8ZJFhdx1+0J89KniO//ZL534l3f+Se57',
        'u6r5bLeAe87TH4kbo2N/9xU37ncHl8WXNWb36S/UXtm/0uOrbjnKT/3mQ/j2Is6CEcGoIMRUwkQlaAAUC1ixiLVE66DVQgRCAKJNJ7kJRA2MojKqDOtlzcnt',
        'TdrWIBKofEkrd8y12yz22nQLRyfLaLcLisKyv9dioS20M+hljqW5Lr1uhywz5FZwJt1CLrNIZgHBWgcI0xZKQMPOTtBzBK6XKB0Xzy1Qezi47OK1V+xxn7z/',
        'mb8D8mdvfsdnvwXcZ6M733mnhB/5lbUj22X97VfuCRrV2WdrJGKEb3rTq/ndDz/Jdj2i2+2lTt1aNNTEut5ZQVFRjdOTN2ic+W+TyicRNNYIgVwgEME4FIv3',
        'Hi9KqZbtUeRkv084tY0gOJsjmUOp6YnQzR1FYSms0Cscc60Oc5mjaysW2xnL3RbzcwW2qOm1HAtYMufozs+Tu4xWt013qUvwESXdJrM3Sogz+2FXP3KpB3kx',
        'nqjYK/cEfaDI3vYjdz/zg3feKU/Nirae/w3wxh8y3HVXPLs9/DPXXXWwc3DZeB921/6zp2BZK5cdWuIvf/sb+I8//V62+hVZq030FiRQ2EgdBA0NitMUG4oS',
        'oxDVEDWgBDQGYlSCVkDEqKAIKg7EUGpMsiFjURGiBZX0eca1p64qrAgj4NRWSSSiaLLnEEsuBkuklRk6LcviXIfCpQ2yt5Wzb2GO/sbTXH9wP8v0ueHWQxy4',
        '8gqswLhS+oMRvvZkxtDttskymxw8JG0OFdCYGnWdpfVeWp8v/GwgIAeXnT962d7OQ4+f+l7gn07W8ueAAqmgcPc77ss+5Rc//bV3HLz2+kMmnlv+XEjKk2fC',
        'u979KX7il9/LmWHE9PahBqx4QrD4IDuQJmnhBhyKQYnp36ISNUzfZzL+NmJm6vV0i0SBaCaLTRKyKwLanMDNQE7TFyNqIERFxTazhwghYCMIgskcK52CzdV1',
        '9tZDvu/rXsG1Rw2v+bqv5ld+7xO888P301teptfq0BVlseNou8ihlUVamdDKU3PeyjI6cx2KVgtrHFm7SFteZ08rbSxgZNqPPyuo9RWpEdbPucxUhSIjPng8',
        'mt/5yPGHbs02b7nzbTfXzXWsz+sGuPtuzJ0i4b6fP/7a5cXutQcXNfrwXIs/7aeyUt7ytbdw6MAiP/mO3+bTJ85S2g51jFjbwsUs1dWiyehChdqkLiGKSYiN',
        'Id0KIjv3hDQyhOlWa8oo2RmgBU3rX4Ggmm4SjUhM5Yuy8zlUQI1BrUONA68QDVoHnjm1htYB3d5gMB7Qbu1jbWPMf7n7fTxZFgzNOsZYCufIROgZy775HksL',
        'LVo5zLVylnptFruWbp5z48EVDiw6lg7uxWZ5g1Yp7UKIAao6EoMnBo8xFmttopUYk375xkyu9y/7xnyy7q0Fa4UYmzIzptcsHRTPXl42t4A5uKhxeWn+uvu2',
        '7GsRed+zCeovuAHu2/seAah9/PbL9s/rfIfncfrvlEPjkXLzjZfz9r/9vXzs04/xwGMnefzxZ1g9s0FVKVvjyNawIkZFrAXjMFmONQYVkyZpSiqLRMC5pnWI',
        '51xeghpDMJJQJY14Mfh0ARAn3CghFUHKdEAYY2wGapEpLyOCiwarGeXYI7VnMFzF2hUee/o0Z7YNV918G5859jjbg222K0mwUah5dGMT6zbJM0M7T2/L3R7b',
        'GxscaUe+43XXcf3ZVY7eeBWu08M54d7PHGNcKXUIrK2epWUs850umRXa1tBrWYqOwRWGLCto9RYQ6wiAGDMD+equnuPcRn26aS7ypmQiiHcONrbGnFnbYK7b',
        'YWm+S55bnEu/p9qDD89+O4QI8x0bL98/b1bXt/8k8L7Jmn5eG+CuN70xvP3d73bxhL7lwIIKKuZzGb2KwLiM5HnGG157PX/kVdezudFna2OL4XDI2bPbnDi5',
        'xpnVTda3S86ubfPoE89w+uyQQW2oxODyLrU3ZKYgcwXBQSjAFibdHGIxJgcx4ASvilqDGsClmyQgoBYDGDxKaMqt1MtLVCSCSDIejRi85EQssR7RccK+uXkW',
        'Fxd44uQGwwBr/S2qwTBNupsSTm0q6zREYoiMx8qqep4+M8BFy9Mbq8yp0n3lYZb3LbF3rseP/sx7uPt376W3uIDNc3wIdIo2vU6LIjMstAqW2jnzXSGTilYu',
        '7FtcZN5mdPIhV910Pe3ePBpT2RnqBCujEWcdYs2uUzU2J+hkc0wtJ5GLwnZysvjrCn7xdz/N0+s1m2VFVQ1ZaBuO7Jvn0N45FuY6HDmwwr7FgqhpI8gFnbfE',
        'HFhQjPAWVbUihOe1AaYGRCeevqnXKa5d6gT10RqVz7UhEWJUhuP0DXYXeswv9RCBGySNsIOHsoxUVcXZ0+s89eQpnnziJE89c4rjJ1Y5cfws2xunGKzBoAp4',
        'MYQsx2WOYByad7B5gXU5xmVo5hAnGGenL4qxGWIM4FCXNahTWviIppJr8mdzy6Ryy9MpHL1uTtEuGI8HGOcY1+WU7ZrKMJ0K/o2AUTAYoisIGKSCSM6DDz/J',
        '4Joezggfuuchfuznfo+l61/Ng6dPMhhvNk39NsYI1kKRtchsTjsXWk7ptAxtOYVsbPM1t67QXV7hymvniap86oFjbPbHjLSmv7XNfN6i127RaxXMz3XIc0dv',
        'rkOWZRhr0ptJmyLqzmURVTn/oPsSoVmiGGv4mV+9n59992MMECKK90rmlPlun3YLWq2CJVGumS/5M2/9alZWFvB+t8JQBXxUs9QJ2uvk1/2Tdzx9Exz51IXM',
        'tdwFEm8MdxHrKK/fv3fJzHecD1GdfJ6Se9MsxeDjdAtOTqLcWVptQ7vTYmn5INfecJAwSnVevz9gY22V4WDI6pkhJ06scvLMGpsbA+oanjmzxpmtAYNxn7oG',
        '7w2bWxVb/QpijjcFJu9g53rQzgjWYloFJjNT51ZtGmjd1ZnGqel9p1tg84p2r8NodCKtDRGcc0SNTU0+WTRNQ0uDWGnaVAoE74mmBuMxEvnARx4k5otI3qKO',
        'ghSdKStLxeBV8JWAVmyU6ZKT9YrcCNn2iKUHTvCNr78Zl8FP/e/f5dc/+ARmbokBHhR6xtHJHL3csTTXplsIS3MZC+02i90W83Md2p2cxV6H+W6bzFmsETLn',
        'sJlJGILu3hwTZw/VLz7tJKrSLgx3/+4n+aUPPsUwn+eZ0yeI5QDUplMlg6zlyJyjNar54PFPc9t1B/jGr38VdR13bQCZlkEu7FtZco88fvL1wKcma/s5SqD3',
        'TD7J65bnHJmDcfWFl4+Tb1AVnEsv8vHTG5xaH7A1CoSg1OOS4eY2zo+wUmOosEbQENi7t82hA/uJoabbaSMmI2LxPuBjoD/yrK5ts3q2z+ZWxdrakCefXOX0',
        '1im21ivObAeyvQeJi0tolqXPizSLWHY2gYJoROuKTqtHu5uRt1uIUaKviLXHZTnEiGqaT1TRp56i6TOkuR2k2RRET6/bZn6ui8bI6bUSXJe11TPEWCM2QcDp',
        'Ay2oTR9r0oaICFYcnkg5GtGxbfbvW2EwCPyv376XweK1bG6OeebEcUxRkKkBBCfCfCcnyzJcy9ES6FpDu21ptR0rc12WOgXtzDHfzrlsT49eIRTG0Ot1mOt1',
        'abdzMgPWmsTNysws5r5rqj65QXRXo/7ZN0eMkW7b8u4PP85/+ZV78Pl+1tdOEMcbGAJCTlSDeqEeDvAMqTY2+IZbjnDHbTdRPou+XBWyDPbMOx4ReT3wYxfK',
        'k3MXqv9VVX7w547futhJhM4vqs+LhdG45D//0vt474OnGOYLWHFYX1NYJSeS+YqFTkGvlVHYyHxWsdD1uOiRUNK1kcLktLMuRWGxWaSTFywdXuaWqw4ytzCP',
        'c47RcMw4luAK/uAPn+Dfv+Me1v0ckcRSNZkjiiQIdgq7TSEHnDja7R6V91x9dD+y8Qz9yuAW9tGyBRIDQ6nxJDhWVBCTGjUjYGM62Ot6yFzRZr63QpZ1KWuF',
        'VoeQCeoS0mPVoioIBhHTlGFMfwGFyVCtgTF7ljM6c21Ont5gYz0S2rC5OQDvcC7Dx4QgBRHO9AOqHhWTeqFmkIcVrNmkXeQUuaVlDQstx1wu9FxgrlvQ7rTo',
        'tArmbWTeOZY6PRbnOxRdw3y3xUKnTZFZstzhMkuWuXS4mWZTxIQRxNjcshe4PToty4fvO87/e/cHWIt7GKxu0u9vN8pC15SbkRgsuQpsneXKTuD7vusbWFru',
        'Mi7js6IzqpjFjmKM3DpZ2591A6iqiIj+m199ZiVzcrRbRIKaL5otr6JkznD3797Df3vnJ7ArVxALy1w7Y6XXI8uEzBkyI4xCYOxL4mgEGxF7aptQjbEoraLF',
        'XMsy14os5EJuA9aW5LlS0KeQU5jc4fIMKxVFS7ji8mUO7l2k1ILO4hK+rhmMRoQYp69WWnMBlQjtFpuVZziKrJ4+zR2vuIG/+G2v46d+8UNsrW3jbRfXthR7',
        'epTGEFWxotOSD8BEMJrKqbY1tOc6DDA8/tQpsuIAwxBRdYiYpoSSaWNqmjg5kzBjnAhSe3rGcmjfHtrdgsc//iibQ08nRIIPWJulmq75XEhq/41I0welGyr1',
        'yopHqcoyndwomRiMUYQa64TMWZxztPOMuaKg53K6uaPdUeZaqcQqQqCXW9ptx9JSl+XFBXJrme9l7FnsNaTFnMzZBtaduR4U/vC+Z/ixX/kIG3YPg6pka3uA',
        'MQkGVgFrBBMjuQRcVTIX4c/8iTdz881XT09/fRY4NSjSLZTMytH/8D+P7fm/3iqrkzV+wQ3wQ80lvL2ll/Xm8sW2i8Q4Y+HwBeK7xhj6/Zr3fewhRtLBDjyx',
        'v8XQKJu50HLQa7XoLczRa3eYb8/TWVihyHqorzG+pKrGrJcDTo1LyrNDrFbYUBJixFqDNYEig07RotfqsFK0Wepa/vAPP8DxLc/yDdfSXZwnhsBiXaM+UtcV',
        'vq6pqjEjP6aqlNDt8uTaOidHBdeUQj2q+b/+6rfyJ775Tdz/4NOcPb3Nb7/nY3zgoSfIDlyJ5oJoxE6ufDGIBiQoFsNir0vRhv64YnPscQs5oRoDFuJMCSY7',
        'vYRr4Fklppic4ZB8XHJ47wqtlnBybYvY6RCtoiK4LEMx2MmiEJobZfIrlOn/GpU0R1HFaEQk3RheHUEtWvtmodZAjTDEmkbzbWJzWIELypxxZM5SFDlFkVEY',
        'mOs6FjqOuU7G3sUeS+2CtrN0OhmLnS6ZZDx2/Aw//Z6PcbLuUGnG1vrZnZSZNMFMN7XWxHKEjtb4xtfdwDd+7WswmSOEOD0yLlxeqbRcpNXKFtdH8TJg9Ydm',
        '5o3nbYBEfoNg7WW9XociN0EjVr5IEw4BQoiMaqjGNYVURB8JeUaFIzeG/mDI6a0+xgqtzGAzR9CMzFpamaXbzenOF8zt2cOBrEuukUIC1gohBMpQMq5LKl9x',
        'uhxzpj+iO7Z0r7mJvZ0NNtgijsagEHygbXIyoxSdjIWFFpIbKm8wXnGjDd71kQe45sCrcOYpskLY225x6PYj9PbMc+vLj/Idf+0/08oduEhd+YQCGcVIRCJE',
        'TQy/pfkutrAMKk+ZCi3qIMRoU9mETAECg2JUcJiGQGhQHVFvbLLPweVHDuAjPPzEcULLMabGq6bSiZQcaBo8erKQ0l0y0+c0KEAzgsTESBRLnERuaqKyp/eM',
        'U6ODGIWgFu9gqDWosqqN/2XsgzVkWdqELeeS0W1uWe52Weq0aXczFrtdxBsefuYZnt6EsQaG2yfJtEozoGn1J4TgkfEAv3mcP/mWO/i+P/fH2LN/Ce/jZ50Q',
        'J/IltDIT5rodu7W9fjnwyckav+AGmIRQB+8Pd9sFmTUavsj+JapgaiGrQdoQJBBrQVyWTv88XZXGWIJJAyxvLCFGah9YH5Ss98egWyAGi1KgCR1otWi3HHlu',
        'yIoec50lWkQyUawYXrXvALW1BJS6rulvD6irSO0jPkTq2lNVJVlMi2dp7wJLRZtjGwFjSsrBKtZl2FbBKNS891NnOXjj9dDpYipPVeaYWnEEJFR49ZR1wJlI',
        'p2WIahiMa/q+xGagQ0GMTQs1NjzD6GE4oNrcYry9ASGDwmF1g9ZonW/4jjdxw01HGI9hY3NMq9OhChGsa8Y1EQM4BYmCSHodVdKQzzS3TWBSl6ceKDa3hWMH',
        '6ZEGzYpNYacx3VOGgPpmqNgU/Krp80oU/FiJonipp5/r7Ooo1epGMMZgJX19HyLej5EYmxN/Wi8ggI019fpJvun2I3z/X/5mlvYsnIf6fLaqI3NGu52CKObQ',
        '7Br/rIMwY9iTZQkr9uGLNUBMp0nwAVHIXEaEdPoFT12XnF4bs24ihWuw+8whImRZgbMZmXNpsZjULPoYqTUwiJ56MCRuD9AYgEiMCVe2quSZo5U58jynXbRo',
        'tQqcs+SuQ3chQWt5UWDFYKNQVTXee7qZcHS5x3qoeei+p1jdOEMQZW5+DlDe/8mH2PI53cIwV7Rx3S4WizMWVY+tImdOnmR9PaKx4uzJE9xz0mN6y9gsw7CF',
        'aI0GBSwWIY5GxNU1svWn+ZpXHeGyAwc5efY0y3su52vf8Cd57etuwRWG1dUBxzcqXKvHqAqJJ9Wc9EYFg0wXybSk0An9RDHNApyMkXQy15hsjAn9RCY8K50t',
        '3SfV2o4TyOTfp84gCeGRGWw+kDalSkwbXWduJEllXACsgOBpEQiDE7z86kX+zl//LhaXF6iqOBVAPd/hWuYMGsPK854EK2Ypd/JFTWHUKRO6wccbuVbi/iiK',
        'p8JQRqX2dRpOqQUxmNqn08jYhJgYA2JQ05yaYhAyxAjWgbVJhKMKdVC2a6XvFYYlquPp101QY8QaQ57nFJmjI45WkdPrdZlv91g7tk3RcuT5PtzeRSRUjCI4',
        'lFe+6lWM6ooYDVWlDIcVZRWpQpp5LPVyli9fZpAdQP2YE2e3Ob5h2LPvAJ25LvOdhPjEGIkefFmxuepZOzPkda+9gf/wb/4yy3sL6rrRSFsYjqDbgd/4vYd4',
        '8NQA2b9MPe7vKN90Yo3jmv5BsTWEsqYqy0T6M4ZgwRiLETPlZqGKMU03IjsbYAptNr3FtO4WnWnbueAQ7QJ/pPJLDKqhWRuxKbSkKcECLo4ZbZ3lxmXhH//9',
        '7+Hqa/YzGqXFr58LrwjIM0GMWXr+dGjVwhp4YUbeiX+T+F2KUyVOGgQRMA4vqZEUSXRnNWYHq1el8jGddg23SUgQZGKABqxNJY8gaDQNQ9ROIUqQKVQXUaKA',
        'ryL9suK0H4ImaM2IA+NwGcxnll4m5Lmhm7cS7NopWN67ROZaWMlwzqDieObUGp+89zOwHcjLs9x2w1Xkpube42P2XvMKOqsPU20cIzMtsryFaQQ5dn6e+QVH',
        '7bdZK/t84p57ufzAErGusbmlKCxZd56PnlzlJ37195k/fITtYPC+xljb1M0xvQ7WkKiySizHhDNnqFbPwKifcEnjkCJPxLvMIq02Wd4h73TT7WuYokfRSFL2',
        'SYqGD81GUJG0cdCmw0i/pwioROzMMHBSAahMeOENfXyCfjUcMKOC1cB44ywH8j7/6P/+y7zilqP0ByEdfJ8HRdpZUI2d57EBpoOC3MgXnzslAjEGRJROOyfm',
        'DldHvBGiy6dJeVHSL3DyAwdNNerUS8iwc0pNp5M6fV3xk0ZPEgbe1KiTIZdMefvph9SGwpD6xUldC55A0MC4VPojRaKiIUzr40wDbWvJ8oR+dAuh1W6xfnaL',
        's8+cYnTqBIxPISaSd/awEYSb93le8cqbwNeYWlPfUXuGo5LK1wyt4aqrLmNFR3z0vuN85pGTdDLD3HzB3vmMrN3lXfc+DfP7We62yceeufYKUTN85RmPRpTl',
        'CMETFcZ1Tbm1Dmce4fJO4Bu+/iYuu2w//bFnMBwxGAx4+tgZnnz6GbZWlfKkoaxCUumpw7kCO9fBtlt4HKbZsBjBtDKChGSHKQ5slnoL0SYrOLFwEYhhkhGh',
        'U0TKINPZhCoYNWShZrx5in3a5we/70/yujtuoL9dYl3+BWUAyKS7PmcY5p6FlrHbvfaLWANNasMYIyKQZRkigjeWKHHnqn1O8p3u/nMC7apcWHyiOp1FiCoh',
        'gJqdu3lCX5j2QQ1VQqfvIo0Nh5m+rF4s22qIIw/9UfoeYsSMA7JVUrRb3HjH67jttbfzq+/9GHV3mfL4KvHxIUWmtApDr91hodWjPd+hJYGVbImjYmE04kx/',
        'G1N5zLjGbG/TPqVcc2SOW2+8nQ3zCE+dOUtn0jtIJJ9rEbtCXdkEIngox4E17RP7GX/klVdw7eHA7a+cI8vaaeP25qi9ZbtfEYJhbb3PU8+c4eTaFutnhqye',
        '2eKRZ45xar1PGBmqSqjqMhXXRQcpOtisjbQ6mG4PzSzGWsQZohWiSSWXnay/RgwlTA6hDKJiYk2sBmyvn+Lafcr/831/hje/8TaGZcSY7PNbh7precjnrAl+',
        'AdY/IUy8gBxisySbFwFxaQMIhGbh7UxVU0kUJ/LLhhOuDa8pEtMJ3lyryY1iZuE22HX6Z9ntryIyQyme3Syyy8F39iKffJ50hsVmAaZfJLXHlGO0HrNyuM1X',
        '/ZHbuOb6q/jl3/tDsugYDzwnT55EreJNEu8428CFTui1u6m8arXY027RLToUFjqiDNTzsRN9RAYU7TaXHz5MLRllFRj2NyCm5n0UK3AGyR1FJoRxgcb9PHl2',
        'i/37Vjh2to+OjiO2QWSso9ft0G23OLyQc+TAfrLiSvK8i2QFm2XFcFgRvXDi+FmeeOo4Z1Y3OXt2m2PPrHF6dcjG9lm2T5cpBMUV0GrB3By0W0ieN8CDQ50j',
        'GtNUvAZRA/UYHW4wWj3B173+On7g//wWbrz2EINR3OX48QWsf77I+QCf/yYorGXRRjoSkSzDaxKIeBGC0cYNTpvFniLGdXrqpnp9epY3DWRo+ohdPHhhB9dQ',
        'Mx0MaZRnD3FWPe9+ET1HED8txXZYpKLNleEDhECoxxhX0uvmdM2Q9WeewJZjsiINl0SFqILRBF0GFXyAKgj98QiJQ55UcCJYiTgjtBuj4aLTolVkFCbgBLrz',
        'CyzMLzC3MJcc+QyNFY2nrj3D/pgDSz3EH2ZOPWfqPu97aEi3Y8mdI7OGXCLtfo1lzHxe0LF9nE0NslhDe6GVXDas4YYjGXfc+gryzjwRw2hcUSkMBjVPPvYM',
        'x546zvaw4qGHnuSxY2vYnkEKYbu/zXCrZqQZAcGHpPhzYmmL5+i+Of74276ZP/W2NzLXtQyGAWPMC74m3ZdOrynEoMwvzfHmV13NU7/8B6yujsD2iKaFWkM0',
        '6fSXiWjFJomiGtsMmHa87GTmOlVtmjSdBfSYShDT+5hdazwR4RrUpOklou6CKnYTueTCW3qHvpACraxJizvLA/uXOsxbz3B7HSsGr4GqrAhNCUYIYLVxz9gt',
        '7lAstQpeHJUKA69oVcJ2CarkJuCIiJzCGTNlc7aKjF63TS5KUWS0W21a84tkmSOzliIE6jBilQp8SaxGaDmG7URLb+uINuDE0ul0yDJLcWZAtzAUEhP3x56g',
        'qmqyPGNxvkfuwLiMq/fl3HLZ1bSXlmgvv5UyCNW4Iqpy8sRZTp1Z5dTqJo8/eZzRcEhRFBw4uI+jRw5y603XcPmRZcoKRuP4JVn8X/IbACAaw9d/85tY3rvI',
        '77zvUzx2KvDY2pC1jTG4hDgYkyWEwSbCmlqHBYyVVLc300ojOoU0TcOenMXcVIRaJ6YszQIzOyWOzHpN6nl9EKLsep/zgi4njbNO5qyChIoslCy2hJW2YbmV',
        'YatIHSKikbquEwRsZGqqFCXBoQmZ0h3jS5nwd+S8K6vWDA/EEBoUTBuyXIWe2W4+fML9T/aU7cLRLSxzvRa9dk47y5jrdOku5hRFzpxEZDwij1CXnvW6IsaA',
        'DmukXyLBU7iImERrwQQ6axssZ8riwjJzRcCWZ6nue4xWN+e6l9/C3quvIQY4cNkytkHefA0hatq0WXoN6xqGox2A4kv1uOeqn77Y+myNiljHV3/tqzl69Er+',
        '3X/6FR463qceDgkmYc8iBYhFnYEswxmX8AIL0RqiRjJjiZJmCCKCGhCbZgTWNdNViWSSEyZmwXFCnmpOYEm0gTiB+FC82ZlDymwz/BzQLgohCmE0Zk4iRxa7',
        'HF2ZZ0/bYcZCURQE57AxNJDlBG+XJlfhwlYFkzblXFBggkbtlGtmx+l1cpuIEKLgg1JVgUHpWbUePbuBiQZHoGWh5XJa7TZZJiwUOcu9LtYYiryHOEPRyei1',
        'cworGGpUPCEG6rrm+GCT+86uM3p6DalKrl2A2w4tMh4MufcjH+IVrQ7z+w9SjeIMPTr9vMFrYsaSfi9iXpjZk15MN8BkE9Q11D7w8FMn6PuM9uIcPvlJJ+GM',
        'Ns2uCNEHxrFGyoAF2i1LVW+zMt9jrmhR+zIt4KBYyQiVMq5qvIKVAisZdVDEWGyDUqix+AhWEwoVNXURoaHuximEZ88JbNsZBsXJsAgFr2g5JAzOcmBPzpUr',
        'Ha4/uI9F9XQX5znYK3i8rjHOkucGLybRhJseXTQJwHd0E88+8NFZWENnyS8zfYsqMexeThKSyZeqSdAyUNeRvgZ0MEQ1kCEYk0hp1jaDR2to5xlF7siM0m45',
        'MiOYAKO6ZLUSRn2PHwbuv+8Z3O0lr33Z5VSDE2yvnmDp0CFikN30hWZji7y4AdLuWT2jX2DzfkGoI9CdS1/Q5iiWiMPYVH9MhiSFsdQx4IclrvYsdA2L8y1u',
        'v+Ygly8t4esKYyzOWnyIrG/12RqUjOrAcBjY7I8Z14HSK9vjIaMQEJcjJmesLVQt1liMQEFEjaTZhCQym5j077O/P1HSgEgjsaqph2Pixlmu39PmhgOOW65Y',
        'YKWrzBeBrGO5cX+Hhx/cRNuLKK7BwEO6B2JDPptZCHFHTjMlEjITrMNkKjtByiYWIrNmZeh02jrZuIQJAtNcbWLTjKUh09XanDwkEp80A8etcZ3KoRhwqpio',
        'UNaoD6gDEyNSRaT0lD6JZ/JWgc1zND7LOnqh7V9m17C5iG6AWW9rU2TEUSRYQ8Sl79Q100WTFoWxjlxdoi6Ph2iouePKQ3zdKw5yaGFuOsSaqDCiruCjoQqR',
        'qhJGw5pR5dnYHrBZlmyXFeM6OVOc3lb6A8+gP2Y4KBkOB6S4wTzh2UYxeRuTtfExkllJ09MYKWuP1hVUQ7pWOXrlHm7Y3+XqfYYbrllioZeRZ45MPG94xVV8',
        '8LEPc6Ya0SnaxNpjRIgN7hUwNISPpoGXXX3JLIytzcBQZ+DbXaLtGeqBiNtdqj0bU2Ha9M+ceg2ooHFC/IlNaWjQENBgoK6R0YhYDxE/Js8CLkuDsFZ7nna7',
        'd1Gbgn3J5gAX+ry1942bg0OtRcQ24QJxiqoIDaXYCNEKtmXYu6fgyFKXI+0W840rQ6orDVY8xniiOHyUxv8hY1w7hqUlmEAdA6WHYekZjgPlGNbXRmxtDlnf',
        'Xme7XzOshLIMeDVs1yUjDUSXEaJSlxUiBmMirlWxuDfnwP55Vjqeqw+0uOrgPCsLGd12jwxBteL6Qz2+6dVX8wvve5hx3aHtCtQKPhrQiFdN9o/T3kNn4N/d',
        'JlE6oSI0p/yuK2JWjCjnjPN3aXpnPibuYLy7+p1pORZnMt2EoIJGEE3EO2JEtMZmY7pzGUtLPTQEXFbQnt+TyHTy4ngM6cWGAk3JrgIbm9uM6xJxc0TTGGEZ',
        'QWzzbU34LWKSpSIWK4GWMawszDPX7eGkJpqGniCKSFOqRHC28UgH2oWhyB2xIYv5ALGXXCJ8gOpQj9oH6nov3sOo9FS14oNlUFYMRyX9MlDWUI3GSEiIhXWB',
        '+TnH8lKLPUs5S3NtWrljvtvBTZQUIVLokK99zWGG4y3e9b4H2BplaLFAEEnolwjWCioWxTIBQhLq1SxOnZHea3LQFvFTTpQ2xMDd1YU5Z+ARdy1+aW6USS0+',
        'dbqQhK2JQibpIAqEVEhFnygm1GAq1ESicVgs83nO3l6PjEBRdLBFp7nJ5KV3A7zQz6is8dogOBO1kZjmLXn/pMmwoD5iJBnXtjKhVVjUeKL4KV6ZzKIExU6v',
        '8p2TR6e4varByQTdSaKQrGOQJLhMM4Hm2BKTJIXESBkCVYzEsibDIJJc7ozzZJkiCcxP9OoswzY/RwTyGNiblXzr667m2uUlPnrfMZ5YHXB6vc/6xhg1BZK1',
        'kjueycA6ghiwyQPVmCxJHkXSpLzh0YBptMRMne90epLLOeBtbJQAjVokmfA1MLFMx49TysiE/tFINFVj4v1o8/HJFWxHhK7Cvrk5FtoFTirm9iwmQVOIF62L',
        '9ou6AYbjiiAuUZmxiNrz/D9l5rpXjbQ7BVlWIVJjbUwsqylomWpY2dUK7lyEk1+ttWYneinGNE/Ap8mn0Yan1DBSSYKIhFkLtVhMYbBxAt0pUWziQBoSr9/a',
        'hsi3wx+yGsirEfvynP0vO8itR5Z58uwWx09vcXptwInVPqv9mo3BiDoGRrVSRksdLQGHj5YoBltkGNdUiM4lv6NZLr8mMpqfsGvjVCGchnbGNIt35yWaokak',
        'gWLyOJLz/QqfReeNeJwGOqJcsW+FlgHnlM7y0kVhunVRzQFmp7Gb20PKWpGWTb6csrsGnRLRGn1b1IhzDus87XYLY6cWP+eddc/qBNwQ7VQjzmW4LMOYiCiM',
        'y5K6qsjsjtszmjXDgFS2GZlIFhusxjR8FjWzxXRDuU6cpAnBw6khhBqjWxzs5Sy1FrhuX4cyRLbGYza2x2z1xwzGNRtbI7ZHgf4o0h9HturIZjmmPx4yrErK',
        'uiDEHO8tIRq8SyUkWHAWn6eeSiaaiSnteOr9MpkWTkulZEsp58Emuss5aTfVJH2uiFHPYjvnsr3L5CZSdFoUCyupAhV5Ufx+v/A5wAvZBU8Szsjw6qgnFoOG',
        'HaFLYw5rG/FMDHWzEHOyPEM0Bw2IaS5xjVNxx+wvbUqMaxyfVJV2q8fWqOQPfvddnDx5nAP7D3LHq17L3uUVRsNtrEulERJnkBbIG+hxB3ZP7FIm9ujW4KzB',
        'SPP3JHoHJlnAN8QMYiwxDnpO6ImwNF9weE+GDwk18QHKOslAh2VFWTvqKPQHffqjMZu1sLpVsdkPbGyWDEclW6OKgTeMglCNheGopowkPpVRIhZI7nmSKc7k',
        'WMkSBaUh5hkxqJFGkNiUpdZOnay1rhtuVSIjCiAh9SzLS2327mkjVLhiDzZvE6K+eDfA81i/L04JJJOT2xDFomqJ+Ckcp5Omr6E8xKlU05BbQyezdPIWDgvi',
        'GgHAJOLos2Nuqkqr1eLJY8f54X/+z/j0vR/HZjmC44qjV/K3/u4PcOtN11OONsHKFI2fULRnPWJM83dG0maz1iSW67PUuyJpeNZY5jUeRDu5TEYimU0/e1EI',
        'bYTghWVtEbymWQTL+DrgBUqvjIOjP/SMB2O2BxWDGvpjz6gWtoZj1jcHDCtlHCyb44qtMjCshlQh4OscHzPE5dOhV9IoN4fP1KOoeR1iY2sfmzmAxnQA4cnE',
        'c/DAIit7euTap7dnXzrgfLyoTXndi7k5x2VFaBzWojaMZWObAc0OPh2bv7JRcSr08oK2c8kqRJsTtllg0jA1RWSXO5k2da81Fi8ZP/Hj/5XV02d4y1v+KJ+6',
        '71P0egtoUP7fH/4n/Mt/9yPsX+pRVkOMsTvUXTn/SDHWNpTrtEGni19SrT31DZ1YnsuMsrb5OWlE4kYmMsaEuRijuOb1MHmjigskSkJUtDBEMVRzljpkxIZl',
        'qjEt0mHlGZWBslb6w4qNYUk/RLaGI86sD3lqteLMwHDidJ9Bf4w1NhloOZcgaJPKKOdSTKfXGiViFax6NAY01Gg9pNcSrjy4QssEVvYdZOHQFbsm25c2wAUs',
        'K0bjETHq+easu1iRE5QinTgSldzlFC5P/jfWgDFTv1H9LF81Rk9nbpEPf/zT3PvJT/DWt76VW2+5hc3tLR5++FEWF5Y4cfwY73vv+/juP30nVTVsNpJMF/Tu',
        'CCQ5n7vzLPrYRPIy06xjmUnE0HN6FJmIDGeaG5lFZ8w0+QORiFNNxlmNqMckb3nmNSfQUMZ9AXGByitlrNhW5VNPbXLP45tsDWtGfUuok1A9lNXsF6bCJuq3',
        'jWAUBzgTIQyh3KRtK2684iquv+og+y4/xN4rriLZXlz8SR8v6iBsaqtxblPF7IZICpgEdUdUAkYjubPEwlHHKpUQM4JtOU/eplMsWqzjgfs+TbtVcPDQIU6d',
        'PcP29gAjQlmNiCgPPfwgahzGZY2N4mQ9mF3NoTSxSzLB0Xc18brTwU9+pCi7ffo1waTGyo51+fTbFiZjvFktgrU7pdzk2zLC7psFRWy6LWNzC5EZiI1JsVrm',
        'naG4YYWz0fLBR8bYfUtQlUiIifKgcQctChHRAFWJVmMUT7tXcPm+Ra7bt59brt7HjTce5abbbiXvdBuYVC+KsA29OEughCWPxiFJE6eRLbIbJprYeuhs6xBp',
        'tzNcbtHMIDWNw8COLcez/dTGGEKIPPnYo7RaSRJ47Ngx1jfWEWumUKuPYLIindrnbCn5bC+qPLcmwhiTbj2ZvS4+f7Phz/ZNiEx78+mU12UWqxCiJ7MZzrYY',
        'e0XaeSpnEMQ2pWScCIoiJoaUW1JHqALD/jYb/iwve/UbuO3KQ7QKR9HpEsNFzHv4nDdAfGGuAAF8rQy2AyGkHAFMY+cxSZib7gOZyhjTn5FuN8fZFGphZssI',
        '3T3C37VoVbHOMR6POX3qFGVZ8YlP3MsTTzzOuCwTnBmSQ3O320aDT4OnSeGhO6f9LJ1A0EayKc954kx6gUlmmYqeU+o9e4b3s2mkTTPT0Ea+ee77Tbj1O/V4',
        'Y4kYwZic1TNDoqYSJ04cqZuvLM3NNCHWJXMNS2YzwniLuQXDkQPL+HJAlvd2y0m5SPKW4kV2A6imK388qjizMcI3yY9M7MEvYKcoTVMnmvwo2y0H1KRQsB0a',
        'ROP91GDvu4c3idbr2Nros721wWAw4IMf/ABVVTXojjamTsriwhzOZZQiM3X/s/9iz5Hn717F591IMkNF2N0EyOdBlJzefM9pSbYbizcIVQmb2xVqHSH4Jl9t',
        'tv9qln44p5JDMBI5fGAfvV6LulynuzQ/JfK9hC6AL30PMPl8PiobdcCbxq8nnv9Ok7bAhDTwdThyW+MyEA0EXydLk5kT3zT2evG8MAfBmoytzS3GwyGIMCrH',
        'U977ZDFlec7hy482YqxwwVJDztFJ6mTqes5xM8HSJwnIauLOCanTCd9UUGPOSZDUc77mBTeInrM1dae9OD/AQqY2MgbLVt9zZlCieZY+IHNTOWq6VeKOf2jU',
        'ae6rmmQ2tW/fclLr2Yz2/HLiNRHRi2QLPJ/1a16Mb0sE6rpmPBpPkYvnNNMKMeHPTUKLNRmiZmr5t+vtQtVcCBjr2NraYjQcTiFLmcCXpkmoVFjZt78ZYu1w',
        'Lqcayc9h3vhZfy55jr+Qnc8RmxtwgphNEa/JJv9cG04FlZytsbK+1bwWKZYRYxsqR/P/pXGPmzb7GtFQkhvl4L492KjkNmKHTyKDtfR5eOlkvboXSQZAOa6o',
        'qhqRRJbacQy78AaIDURnrMU1YQ8TYtaFAhLknEbRN4SxzbU1vPe4Ip9K8ZxLL0M5HmOdo7ewTAhhB5KdcUx+Vtvrz6V5NTPGXTN8JdnlnqcNB8mlWUSz8EMI',
        'xFATJAlYzKQ2mY4f5LwNdF5zTBqirY1q6miIIe4iws2CBghEL02fY/CqUI2ZW8g5sHcPsR7Rmw8s6EcJJ36PsPx6qoVXNzpmvbQBnu30q2pP7WNzzcamD5ix',
        'fzvfVRTnItZKAwVOFuZznLwTGkMzrT175tSEZUFoFplMfIZCYGl5D/tX9hDGgya44rmKuecOBdELdQdyTnq8SHotELIsCdbLumK7P2RjbZ3gazqdLr3ePJ1e',
        'D7FCVY6JVd2EX1w4cFdm4diJQa4RxsFzfH2bcTBYcYQpELFzoZhJX9QYEWjTI6nA4mKXxcUWLRcw4RTl+B7m2yXDzU8SRh8i3//n8HS/MKjrxSbDxRewB6h9',
        'pA6aXni1jWNx428/qaUnVYcmHrrGEmtdaoInbEx5HidNQ2RTgc2tLUQU6wxRwbnkDh1DMuzds2cvy3MdQj1+LtBzpyR6lt/xxG5F0V3ucglJOgfKVMU4R6vV',
        '4bFHHuUT936ST993H08+9RRVVXH44EEO7j9Aq9Mhb7W57pZbefktt9DKasaDQTIO5lz9mMK54pbGf7VCOLU5ZHsEpl0gWu1SmckkLapJzYyyk4opAnv3LtJp',
        'CW3xtO0ZRtufxikYIv7Evag5gj3wLeiLSIV4PmvY8SWmg05Ol7JKqiw1GbMzXNULfNHmg5xzyeLDZTu18IzoaXYzTOpkmSqZ0gLvb22jIZBnOVYjNnPYiea4',
        'rrnymuvotDuMN7YRZy4sZW248cgMMW6G5qAXCqm+MB1qF6ViNBrz33/yp3j4wYeoqooTJ08wHpVkecYT44rjx45jrSNo4Nd/41e58qqr+LY/8Sd41StfSTke',
        'T00Epi26kV3M58YZjEjG5lg5vVlTW5v8lsKzn1axOfknr6FVz4F9S7SskDOgnZ9E6zWGQ4sVx/bqFnlnjfmDL/I87HmsYfdifFMisLE1YOwBl7GTNqqftdIQ',
        'MVhjk/OzSPLVNzuUmsni3JUoP+PtI2JYWFigyAs6rRZVDNOSyzR/Xn/zy7HOJbvFZ8EINAaMlUYk3tizz9I3dHeKuZx/Hu9Ap5oC7cbjEf/qX/xLBoMhy0t7',
        'eOjhBxn1+/iQ9Al1WVPXFSEG8qKg1evwwIOf4V//q/t567e+le/8U9/FuBw2ztsyAziYXdvQGKGMhlPrQ9b6EPKCoP45LV8mdvLESK+Vc2jvEoWBth1DeQJf',
        'DynLjLq01HE/e/a9Ag2XmuBnbYK3BiXj2oObcE7idIQuujuMIaqZZvG63OIym2JKTaMEI7EU07WdMq/Og1NDROqK21/1an7vnb8GAq12i7pMyMpwuM6+Q5dz',
        '2+23U43WE7/o3OOj8ecpeotsba7R6nTTZikHUzhTZ3D/2Q2tjX2jILts2if/Oyo9Dzz4IL4qebB6gCuuuoa3/PG3cuTIUZaWFpp8tQHHnjnGxz/6h3z6vnvT',
        '53eWn3/Hz9EfDPlzf+H/QMN4egAkhdvOYCQR+iwqjvUysF7XqOQ7LhDnbM9ZlMmE9LqGWLHQzTgw16OQiNMhp06tQsjJ8xU6e29l/8u/F1m6jRjjDtXl0hxg',
        '9+cc+7oJaNOphI+GxIXstk9RkiTRWYOxmrS22iiwZKfSC6rYqI18bzc8aBTGW5u8/BUv5y3f8u38xv++G5PlqFpGoyEhKt/1F/9Prji8n9HGyYYWHM+DUlu9',
        'RT7y8U/xa7/0c9z8ijt423f/eWI1ghhmav3dGyCqkmUZNsvSKe7DDlVBUrbZ0vIyf/zbvp1P3ftJvuWtd3LH7a9kvtfG1xU++Ob0tnzV6+7gm/7YN/CpT93L',
        'O3/j1/jkxz/Cwtwcd/+P/84N19/IW97yZta31lKwyK5pYuPuoJaI5fT2gK2qxEie9NYXqNMneQwSFBMCVgNRK/YszLPcKZDg8RLJ97ya+ZVvpb3nDuzyK/C2',
        'lXq7F7n5vYi5QAkGjTEmHe2E76k7Voe75gaasqds42kzXdgyg4NPPnYGK9/94yc8JG6t8af/9Hdz+ZXX8J7f/W3OnD7Fdfv280e/5a289qvfxGjjWOIWMeOE',
        'MGOOqyHwe7/5yzz6yEM8+ujD3Hb7HVx7xSEG21tYZ3YaSG24R97T6fV44qmnefDBB3jd615HUWREvzP5FhFiNeZ7v+d7UPNnyQ2M+1v0V/vTDINJdsJosIUx',
        'hle9/GXc/opX8Ju/+U5+8j//ey6/8ioOXXltCsuYkWMmgCElgkVNVjPDUeTYmS3GPqI21fUTq/gpsBBjQ5lQJMZmHpHAiMP7VyjynFG5xf6b3sDiynejtiAq',
        'VAEkXNwagItiAwyHwyafdpYuIBdGVCLYIE32lTkPeNkRaqfPkwZG5xJBhIkEXLfP8uaveg2vf/1rqcoRnU6yIK82nsKQSqtd5Yw2DWXT6L7sFbfzyU98nKoa',
        '8zP/4//P9//Du+jNLTIcbhOjTw1lkwrem1/iiaee4h2/cDcP3P8pPvHxj/E3/tbfmjo5zDbW5WATEaGKirUW1/RHszzBCet1WI4REb7hm7+Rg5ddxsqefVxz',
        '5RWMN0/vaA9mQKqJv6hqZGN7yNqgIqjDxB1Lpd2WjOccLKp47+nkOVdffpCWM9i8iywdpSaDurHyEnnJLP4XaRKcqpaqFKK68+f6uxbtJLU9NrYpluAtGkKi',
        '5+rOQtVGVTOJPFLhHJVwckmLIWXijjbPEvpnKHRMGKwx2F4naiBO2AoqDZ8glWDJXUUYD/u8+WvfwtXX3kA5rvjMJz/Ov/rn/5jPPPQo0RRkRY+806W7sIhr',
        'dfjwvffx0z/z0wwGfY4/c4JRGXBZO5HXZugFO2qsRpAy4QXKTqaaxoYAqIprolDr7Q1uf/mNHN2/wHD9ZLoxYoQ4gWDjdGZiSeEkG1WkPxZEUwmYeoYULqga',
        'E207JgqK0YBQI9GjvmauJVy9b4FcA+25BcQ6pDERSPX+S2fxP7co/vOYsj8fGDSF1wlekhLqObhmKUnEWaI1+GgYVTMYzbTen8gLmwJqRmhzoXgQ4+yOo5pJ',
        'wpqgKZ93V5Q5s9CmJBRGS/7cX/hL/PDJUxx/+kk+ec+HOPbEo9zx2tdy6NBlZM4wGGzz4AMP8vhjjzA/t8hDDz7A3OIS3/sX/grq61SP23MgUdkdxrE7u+Dc',
        'QyRNTKyxlP3+1A16N5K288JOTLSCcZwdVWyMFOs6+KjnkIrSzjOaBnMSPDEmK3WpRhxcXmal18JoRWdhofFVvTgnvtML7GIqgUQgROiXwyYTYCe6U2eoNzrR',
        'n4ii1mKyjKCBUQisDSNecmwYpf4gNCf2pGyfwf4n0zRp5FVGTCMSaaabE3y7MaONMZ4zTN3NKxUxVGXJkcsO8Q/u+mH++4//KA/e90lOnz7F7/7Wb9Jqt4gx',
        '5RCLwHhc8tjDj3H1dTfy1//23+fKg3sZDbeSveIuuFRnA2kaqyOd8pMmf87o25BdgR1MZZ9TSebE66cx4a3VMAgZT5zaZG0Q0HYLytEFV05sMH9igAYBKlzk',
        'qsN76XQLxI+xRfFcbONLPcCFnqhQVnVagCaVwzJzEp47JIooYi1lqBh54akzGwyvXKFrBKMRxTaLOF5g1NTcDjME+3RhaKr1Z9yfz1ljF2ykJxyZctTn0HKX',
        'v/8P/xGfuf8BPvDe3+OJxx9h9ewZRsM+MSrd3hyXH7icV7/6tXzDH/smlntFs/iz1GA+y897Poxx7lW8EwIiF7o25UIOBIpIzlYZeepsn1G0U77qLhq/nlsC',
        'THLXlMIEjh5YIreRzGUU3W7z0sqlDfC52aND7ZsaPyR4TqWph5GpJ6ZGP9X8SSaMxtCvuzxwYoMH18a8bP8imY4afnrASACtEWmceMQ0M4WdYzLOQpWh+Vpi',
        'MTFZmYTJ15xSMXQ3tWGSLINQlQN01OfW647y8pv+CtuDIVvDEeWgTwiRTqfLyvI8vXaH0fYmo8EWzjlCqBsPH51aoZ9b54gqNu7QDzTqLvTrfDKp2XGqEEmb',
        'e+JpK4qKR51yZnXEM5tj1GUYabQQzTKYNs0N6iMqU9t2DYFOlnHZniVsrCG3mKx90ZY/F+UGUE11alkFtreHyQhXZWeRyY5Zwi4ej5Lg0nbBM+tj9izO8977',
        'jmPsQa5a7NBWwUaPU4+KNhYrcaqO0YmMQ2Si4WoYpNKIzxs7xgseg599pC1GGA42AcicY99cjlvchxEh+BpfDdka93HWTcsena30ZefqEc4vgSaLPqXvxnPC',
        'ymbzd88p22Ydsxu8I6hwerumX5uGDVhdwEFjZwNOpdCa3B/2LPdYnusR6zF5u028yIdcF90gbPI7CZryqHb6gslCld1OlpMXWBUPuDyjDMLDZyuKbhv/6ZNc',
        's9Lmuj17WJrr0ckEZwqsqci1xoYKo2nSOeXQy0RnLzuOD+wmrZ0rJJksqh1KxQ4kqgK2sTNBFV/X+KpqNPQpnihvjL70eSJk0kgc/Ywrc2KK7pBbzhPITE/v',
        '5vZsso4nP3eMlnGwnNzwbAzCdAC2+4CKuyBQjTEhPDEgoWahO0enSJbx7flFxDRy1ov0+cIGYfoC7QA9J25x14kjO573siNt1MaRoQ4Bk2dsxsD9xzfolz2e',
        'OLXFh2yfPfM95joZ3ZbSawW6NrLUMnStMN9p02l3sAZyG8gMuJkcqqhxOl3QKDvNc9M36IyVicw4KJ8vddyJOjIya2Ty+emmnw8Ne7rAm+mymaEu77hPgMXQ',
        'HwWOneozGKcpul7It1zPD4w2MYJWXHZwD3PtHBOFbG55irZdtD3ARUeGayi1zlraeYHE0UzkUIO4qxLChOU5WVQWbaA5KT1FRxjWyhNrY/I8I4Qx2dkhuUQK',
        'p3QcFAZ6uaGT5fRaOb22odMS5jsterlloSX0iozc5XTbGa0skFtLFnIykygXJsZGKO9BAxpSyaTqk7xxKv+beEcYJumG2vAvdFYgKBdgieruk3+XKL7RCKjG',
        'xvS3cayegX9l9gAxprFzlEaeyLS0UwyrGyUnVyvq2iaPx3O0wkYTZypoaDyYIhp9MzsJzC05lAEIZK32S74B/pJvgMnVnueG/UsFma/S8GpSb5pnVQY2Urx0',
        'LZd9Ic+zptIXvOSMNRBDhVSKbewKM2tAPZkTWjkUObRMRScTWibSyS15XtDrFLSc0nbKXCYst9t0nGHOWboZFK2cPDdkLrWLThRnAkIgzgyQrMZpYqRpoMRZ',
        'fY/M6IAvJOA5Tx6qev4cZkLznvT18ZwMoEn06066XoJjPRzfqDm1WaYknng+QK4xSU/RmKgQISI+oCGw2Glz5OA+rAlYm2Gygpd2+/sikeGignVw5OAieXgI',
        'rStqQzMPSF73586nd+HlaoheGdcl1bAiL1poZsEqOMEFi3hBbUYVLZVWeF8SS0Ul4mLENrpk5xzOjcmzjJbNKCy0bKDt+rRE6WWWbstR5JZ2N6eTW3qZYb7I',
        '6VmhbU3695ZiXE3bCS1jaYshxyASkam5rqZpaozNHGJWSzDjhj2hczRuFGbmt5EQlzC9CdhJUm0O4oiITUiXTnqb9IkrzTi2tc2pzRKkTQxxatG3Y8e041Uq',
        'UaduHFqP2b+3y+HlRUQ87fklcPlzarkvGWM9yzUQItxw3RGW2n/IWtXHFh2i2ob4Faf622mDeo6V96RoikEZD4bpBDYRTMREMMEgLgebofgUCpFZTCtvAqi1',
        'KRMcQwWpPba5YVI2GTgHmaTkgiyz5LlgrNDKM9oitDXSbRnyXDG2pNu19DKhZzLmbEHPWuaKwPxcQafdpp1busaQW5AYsAasaWSQ0myKWV7UROzTcJ3SdLaJ',
        'i5oGf8guMcSkKY8z8uWoQsByfKvikZN9+t4ml7gqTq3Sd80CVCEGJAQk+pQGQ83exT0sdFsEv4br9NIh5fVSCfT5lEG1h6uvPMSt163w/vvX8Orw0iKYGTfm',
        'aRD25EbQnZN0cuk3o/+okhwiGrQnCGmCGcM0AkjrmjD2iW9jEkITTAA3cUDeGaJ5oKx0Bgwtk4zSpPd1RlKfIB6XgbOOPFPmCkPXCZ3M0HERW40wYZW5TsF8',
        'tyDPhbmW0DGB5U5GLzN0ipwiN2RZTm4dmUDhkjluDJ6I4qziYmjinvw0WE9jY2neJLjEyQYQpuP0moxNafGJk6vc91QfKbrNLZJO+eSebiDGJrZ1UkoFVCuU',
        'CmMii4stMB4xQtGbJ+pLjvZzsVAhhBAic3Mt3vyqm3jo0fdzuuqTm3RNm8QjnjJYFMXobvczzpkaT9NPZn16ZoPlJv8v6nS4phNlfNUESusOaayxlNgx3pzc',
        'XE5RAh4YRp+OWmObnK6EwFgRnLG0WzlOI049nTzSaXlsJuQZLLQLOllFTqDFgBaBbp7RLnLauWWh16aTC+1MaDlD4YSuy2hZwYpiRclQrKYEGxNDww0SwmR+',
        'II7aGM5WhvtObfGJJzZYLwM2c1Sjcnc/rjsgxJRPMp0pBHKJHDm4j9ymrGVpdc+ZRXwZboAdMtwLUOepUnvlq151Ex/58P38zqeO4Y3BSRdRIbiJHYnZaYxl',
        '91R21vNg1hZlgo9PTGF1ZoPsIplOmX4TxfwkMEun3JwdXlzDyKxmPa1SaB/NcG2CvAQxVMBwVIKYlFyvNTAiNk7WraKmcJbMGDq5Yz7PMUSslBRWaLkSZyqc',
        '8bQctJwhF898yzGfZ8wVedOLWJbaGR0nZNZinCVa8GoY1LA6qPj0iU0+/PAZ7n96SLawl1G/QoLumstojMQ4QZnS7RJjbICHwFy74ODeZZxWtNstMNlM830R',
        '9wD62QPHXzx79OYWmN+zyHd9+xvZGv8GH310g5DleLWMq6RQMlkqOQhpCYaZaWeCDeMOX3N2itxUTfFCfkF6/g0y9eSP506hd0xHRc/ddk2xNHWflZ2NZZOH',
        'jmKb7yGVHN4l5mm/rOlrnXKSTfPvTTqLFaWVWbLcYF0q13MbyQ04qWibmrl2oOPSxuo4mGs52jbiMouaRIUYVMrp9SEPHN/g1LbSWTzEsF9TV9VMMBhTAVIS',
        'v+yQ36ac8hhYnGuxstDB6Ij2wgHEWtSHl3z9/6IKYkSE2geuvflq/vL3fD3/7Wd+k08+usrYzGE0pw6NdbjkRA34hhEZm9VuZq9us9Mwx4m2uEF6pgnpMsmD',
        'nKzX2QCy9BknlInJII6o50D3eoHBVtgFIyYIR6bFl2qKflWA4Gec02RXdlZstkkNjKWeojrGNPnHJiXQRI1krkrDvMzQKloUGbQk0MrT5w0+MOiP6I9qvHTo',
        'LS8wGNT0N7aapnmnl0rygR0dtjYZwNPbMXoO7l1h70KBMWNcZ+nLpv5/0VMiRYSqjlxz0/X8hT9r+e3f+QQfufcZnlrdgmgJdQYhB8mxkqJ7YsNNMDrjdiwT',
        'tkwSjIjEaRbxNFR6kuGVvBBnhlWzVtgz/zkJjibOYPHPde2fy9qURra5s1c0+B16xS7HBj3Hv0eneWKIIWCbIVtCsQIRsRGR7WkSpZmIKyQ5QHeyDrl1nDqx',
        'RlmWCU0Sew5rlhm69Y4ASWKNiTUBzxWHV2i5iDMZtj0/1UZwaQ7wxYGF6lq5+tpr+fOHr+D19z/J733gE9z30NOsb1ds9YeMRwaxDs0M0aZUxMkvzTb2fapC',
        'jBGPEm1aytakCKGprYektHmMmfrzT60EJ2Ed1p7TB00Fvs/f9Gi3Ced0rRjdTYqaXDQy8QbWc+f3U2ewZjOG5OzQLHhCc2oLBAmEyQ0lBmzBdlmi9UZa8MY2',
        'OdnnNLkzmogU6RQR9Uj0xHpMKxMuO7iEk4pWtwuuuOjx/5eEKP5ckUxdB1yR8Yo7ruWGGy/nxDOnWFsfcPbMJo88epJTZ1Y5u36WMxt9htrCh0hZjqm94DVD',
        'JMOIwZmM2qdaW4zD1oKLECY3QDBTATiN6lGbiFCViIQ4TaefuCkgkigRM/HUzWhqF71Bo+yOTjK7+U67iidl6jqhyNT781wT4Z1OPABh2tTpDMVbJ7OSqTlX',
        'aFwq0oxh+uG7KaM7HnI6a6oUkVBCrNBQsTRnObI8j40VrncgBXd/mdT/F80GmA5xolJVEVsUHL32Cq4yaX3VVWQ8GrO9ucmZs2us9cdsbGxy/JlnOH7yLGc3',
        'K04cO0NZRbYHhvFY8MZhbIFVRTQieYHNCxwOI4ZgDFEkLSsJqGsowtpU9eIaGDRM41XTgrMz33NAp+J2QbQRmUzKGGt383/MuU5zF8jfPScmKc665l3o/XSG',
        'qarn+WnMhC3H3RRqmYoFms+R6A+iHo0VhBrCmKMH93NoroM1Y7L55Sb3ly+b58XJCX4uDWeMlF53SgQj5J02++Y6HDxyMPn/R/A+4MuK8bji5ImTbJxd58zq',
        'NifObvPII8+wvj6kLAf0+33OrJ6gf6akrg0qDrpzaNFB8h55kSNkRCdNs50S0yf6zd3SSD/TQM+EeszoCXRWejajRBO7G7Kd3kSThTujixBkJ0FmFzK1m0uk',
        '50FaFyKgf7YXPTS0hwCxhlBBs/EcNdceOUCnyMm7BaY93zT6L5Ed8PnmBJsXOCn+QtPhqKmez3OzO0BFdhRkVeVnHMvTP9qixVy7zfyeBYwBK4lvVJWBUAfq',
        'skw+m8+c4qknn2bz1BpPPnGMR4+d5my/z9rwLNtrkVHlwLWgNUfRmcdIlmBXK1NLlFRqxPNzjESSpkEvtE5N+vgGJZreDk08qpmo35peQyfdu+iOJ9Bz0qbP',
        'yWbZtUdm7dLl/Ia9KXsINfh08muMEDy93HL04ApFZnG9ebDuJQV/zq5hczGXQFEV5yyjcckffOg+Tp7eovZpNG+znMsO7+Gmay5j7/IcVmBcp8FNniWBuq/G',
        'dLpdgnUMS9+E0Qkmz2gVOW2B5UN7eMVrb0KAqoZyWNLfHnDq9GnW1jY5e3aLcQlPPn2GX/31D+BDF81bhDw1lJGMYJRofAqOtgZjssaBpLFpnBUV64xaK+5A',
        'n1HMNOY0aZLjbodoZEozFhH03OZ7tq+QGZhW9Vm0zeeqyGT3UacJmVLfUL99nUwGwpjD+7tcf3AZm1Xky3uT+EW+jOqfi2EDqCqZs5xd3+D/9wu/y6Ontrny',
        'mhvY6o956IHHqEOqw69Yzrjt2st44yuv5YarDjHfy/jQpx7ndz7yGRbn96BhwCtvvILbbryGuopNMNyOz1BdK8PGKyfLMjrzBXNLBfv2LbO5ts7yviWswE/8',
        'yL8n336ArQ0LJkezFrZYwBbzSJZh2jmSWcQ5XK5Y6/CSGDqh8f+cpGBO41kl7BDXoqDBTHuCeB4HfOZW4XyOeNIh7NT1Oiu0nkEVdtzh4jnJkdKkzTR/HyPU',
        'AYJHvYcQcKHGhAGvueU2LtvbprVnD9LqNqo0Lm2AL/osoKr40bvfw7seGrH3yFHkwJXUp9co57cZl5Gq8ow2Kx748Ene+bGnuPnKPbz+1S/jl9/zUY4NLTfe',
        'uMijD53mf/7B7/J3v6Pmza+5kVEVdnS/Td3UajnyDDbWh3zo/R/lwx/4MJ/52Kc5/uTjHDi0j9teeQtnT56lHIdGlCPgDaFcA9YR6yDLwRnILXXeQlyBOAfO',
        'NoNjwThHluWIsWR5jnFp8l2HSPC+QXJsevnFTK0PJ4e0MWbnpJfdOmWNZib0YrZB1nNKHrmAvDOJdpL5lU4nvfgK6sb7J1RIuc1Vezu84fZrmdu/hF25bBcP',
        '69IG+CLVZyFE5rqO93zgEX7jY8dxh65lUAnvv+czbKxtUZaRWAeotqgsSNal7+Gxh87wO0+8lxDn6Mwv89GHHieMc0zcz8/8r/fzyusuozvfw4c01c1zhzNw',
        '/NhJfv89H+Q3fuN3+dgnHsQPPJK3MVrw5JOPc89Hn+TG2+9gkO1DF4qUdm5zTFTEe4wmaDHEgNaKxBKo8RM4NJqpp07dOFLELCPPCtRaxFqcMc1it0RtJxWX',
        'CEnKmzaCcZZowIuCyRIdRHZyhnWWGSsXyoC8sNdYUhfIbsczBUIJYYyEEq3HdEzF17/mNm66+Vrs3v1EHMJX2gbQF8YZbvKaGxGKzFGWkY8+tMowdGiXhlBF',
        'tjfPoj4kL9CqRsfb+Bgh90heIHlOGS04x3B7hMYKqQMuRu575iSfefgJXveal+GD0O1YThw7za/++nv5zd/5OA8+coroFTd/I9lihlGLhBrb2yZUQx4666h6',
        'R8BkTBQn2tgwBo2pXg4NnVhiYmNqRCe4e0z0AfUBjYG47anjrMnpJHAuQ0wbdYJtmTR9dRkmb6G2oGUCTjzDYJG8C1JQ+cRGlXaBc+30vckM1U9iI9NMQ60o',
        'TY8hFtSlml+URPiu0zQ9KiGOEEok9unYij/6+hv4tm//Oop9hwmTWKSX4OKe5TteXDnBJkE7/+t3PsKHH1nlgSc2ybHE/jjBj+MSGwNaemI5Qvw4TazqEVop',
        'WjgkU0y7BKeYOqL1mLIaMTizwdNPn+Jr33gL2xtDfu+3P8RP/8Kv8ZHHNiA/gFs6mrxztHEwjhargTBSJG+j7WVELFPfwkaOOX18ckgwseHkS0w3QwiEGME2',
        '9iUTYpmPmBBRX0EcgvrG57NC4giVQBj4HWKdU1wrY++ePeyb28OnH3qYWnNs0eHowYMsruzh5JmzbK956uCosEnGaIG8QMRinUAG1rl08zT5v0ayqbeRBDAh',
        'lT1KSWE9Bxcdb77jFr77e/44ew4fpJ6KZr58nxdFEWYM/PSv/AE/+/5HkKVDrJ7epDozoLvPUWuJqUeIj0jt0fEondBZnjx/ap8Wb1PeBCmRqkarEbEcQhXI',
        'TcEv/vjP8lvv+gCfeXybU2OL9vYgWRtsajyNyaZi8hAioS6wuYN2C7AobiYdOk7fV0NAQtaE+zWzCg2pqWz0t9PgP+/TWwQTPFAQY93AjsnEy2iiNERt8N5q',
        'gB+v8eT6GZ5S11AkLNVGYCRrvOWrvoE3/vXvpt1b4Jljpzh5YpXV9SHbg22qcWBjY43jxx6iP6jZ3goMq2SJqLZNrZ3mZ/IYEbodZXkx5+C+Ba46vIc3f/Wr',
        'uPW2l5F1O9TVhTOSL22ALxDxyTPLE0+d5H+/+5NsdS6jl/dY2n+Ik8cfoH/sabKexYpCrWhdIVWZ/HXsJPxZpz79sUoUXlum2pVqCBHe/8FP8ZobVrjvgZOc',
        'qeeJvaWG2lCDzTCmIc41SfBxXKJqMEWbaF3ToNpmsTTWixOkvcnUlUmYR0yEOfF+OsCicVUgS5tAvIfoQB0SUmlELFGpIAZMsEl8HmOSGeKg0yXafMrdER84',
        'uTHix370Z/j993yAP/3n3sa3fse3sqdj6QclGpv2WjXg7P0/zeDsxxiMSvqjwNoG9PuOM9tjtuuAxpqDi3s5cvkiB/fPsbLvVuaueBV5r4sPEMJXxuL/kpPh',
        'JoL4Bx99mlP9QMgCcdTH5RlmaQ5/+jTl8e0UsICANZhOgRQ5ITOoMbhWgSsyynFJ9Okk1ZjkgxoidFv8+gfv48HHFpnffxWnnjyLxJTrhfiGARBxWU6MnlB7',
        'tKwRkzchD2aH+DZtMCVxjRpIU6UmNjkCIibV15lF8E06DURceu1cmrBKrImaQwiIrxIUGnKUGsVg4xh0SEDR1gJxbg+YPHHzaw+ZxxQB/B4+8+A6//Dv/mve',
        '9Vu/w1/7v/8Sd7z6WjaHGWXMyF2LvVe9kcvaT2D6f0hm+xRzberQIagjUlITKcst8uIoneUrGHavYZB3GVe++Vm/PFrei5YMF6MSaiWOxgzqEu8DWkCx0iVu',
        'Rfz2KCUetgqkk5pekxVEyTC5QzKHU02LV/U8DxXXXeKRZ9ax5TCpl2qP2KzJD1OMRPBVamjHHomCaxXEBqGZfqK4E76h42EKvyhyyGzSG2tAq3F6lZ1FLckm',
        'RcGIJTnym6TdVZe8PoNHrSWGHA0B6hGx8mAsxhswGaY7j3YXUeOmG0B8hOgxoca2eoRqiff8/sM8dN8P8t1/5hv5jr/452n3HONRTWhfjz3yt+ic+nX6q7/N',
        '5uonaDnFWYcyYtCvyee+Hi77S5zNryaogxCmU+mvpOdFaYIP7VuhUGFQpUAKEzxOa8QGTMdiTBvFIrlFnSUYwRgFC8EIUSPibJJIhjBNaVRpCGnRkbeWqEOG',
        'jsYIHtfOG3WZQvAEVUId0EGFjQ5pzViQzwyiJHj2tCO33nKITtvx0Mk1Hj6+TW4FV1Xs25PjtGZ9VLHekOtsEMJgu0FdDNgMlzmMlpAZvC3S4g+hsUf1KJ6o',
        'OaqevNcj37vCSCGWFVp6tIrg000nscK4DJN3ODHc5l/9u1/kI5+8n7/59/86177sBvqDQE2XwaHvItv3BuTBf4z6e5HcUFeeup5j/rLvYKN1A+pDY00pfCU+',
        'XzIynKriMsvq8XV+7ZffS1XVBBkiwZCFGuNLiIE6+qkNitAIOGwDsRtFTUyhGpASJkMq7cVISkyPEKOAZOA6IB4NHovBiqX2volQilCVMBwheRfVmHx3zI4v',
        'kYjBasmf//Y3862vv4purvz+Ayf4R//p16gqw+3Xr/A3v+ct5GHEqZHhrp98J0+e2GTewpu/9lW0bcmJU6scXx/zxKl1ok02Jeps0h14QU1EpJOsWySAT0kx',
        '8ysrODEMN7apXAnOo3VIaJJ3GNNJB4abQzvLvPsPHuKJJ36AH/iBv8obvvHr8aVFyw3GxVG6y2+iPv4AqKca12SdG/Ddm1G/4zb3Zfl8vmS4F8IaNAK5wIfu',
        'uZ8/fPAk460BXjdw8z1EDCZGvE8ENsEgEpoTdAIdCcYZkApDow4zEbU1Kp6gYSewurHzQ32a2kbB+4hWoRn8WKg8MuyjPhA7czNmUud4lsbA0pxgq1UoI7F/',
        'lkLSDXLbjYc53BuR+SEn1weM+9sUGvmG113L3/vuV8Pmk2Sd2/iF9zzAv/jJd8L8/pSeKDLhXCcs37gkNAmJilAPR2ysrhLml9C8jZWcmAe0rqGu0bJGS4/4',
        'KrlmO4PJrubx45v8o7//7/hLDz/En/jT38tcu4XWW8Sl12HP/BYxPkyMbeZWvoqhO4jWetHHmL7A1qBfuhLIGEM1rrnnE48yjm26bctgdZ2qv04Vm4yqzOGK',
        'AnEGz0448yTEWjQ0C2ci5PZok1w4u9WiJmKXoKhNt0gMSSQSBSTUMOyj/SHS7aW4VJehrhkWNVdABCgM7W6G6Vg0Wjb76yz1AnvmMm68eh/GRsbq+P2PfoLt',
        'zZMcXFzkm95wPcOzD+JCzemR5X/99nvRotO4R1w4KT41/SkjTKua0fomSobL2tgsxxVC9DVUnpDVkNVI6YjeJs9SbzC9NmvjDv/iR36NBx5b5fv+xl9g72WH',
        'GVY53cVXcfKp++gu3UJ94DspPdMp8lfy475kW7E5WOtySFnVqGvT2uOg9tSjEeVoiDUWl7dQI1jTaE+MxYhJk9Y4DextaNKB6D0S67SBJE6dzZKhLBjjklPC',
        'hHIcInG4DaMtNEZM1iLahABh8sSnbmSHSqDTzti3NI8zntF4wGtuu5pbXv4yTFSW24pKSRTlNbffxOVXXUfPea45mDFaH1PMH+A3f+uT3H9iiF06QpyBF1Wa',
        'lPtJNoFrAi6cgyqk2UbpieqJIpgix+R5CtFrbg1xOcZnBO/Al0QX0NYSlAX/8z0Psl7+N/7O3/pzXHbNZfT3/yl6xfWwcANDdxkS41ds3f+l3wACMUS67Yxb',
        'X3YFH7rvIwylDSbDzRUU8z2KuqIuywafT8o7rKTygCZFZRJ8F2Mj1vJonagJ04CtmIZk587BhfTxMhqhww207GPmVzCtOdS1kxbAFkkIZhIUGHzJ4eUFDs63',
        'sdVZWlLRniswVrABfO3xQSmoeN2NB8C2oS6phmt05hdYHSjv/cSjyMIBvNgdR7bZC1q00dI4kAKxkeiHaL+PyTtJqNVYvLg8Q5xLKTU2AxeR4MAXUNfgqlQm',
        'uYLo2/zOHzzG5vp/5Pu//89z7S3XUbW+aRJ2fGnxP5+YVP0iviGJdfva193GgUVL0PHUzkTV45yl1WnhshxnHc5kGFxD30pKXBeVTBUHZFEp6oDzkxWiaB0S',
        'VUEncUiJpGYkpdDEYQmDbWS0DTYSWznquojtYEyWLEtMMwdohl1H9s+xPO8weHAtNuoep6sOZ2KPsTuAt4fR4gBB2oTaU5cVVnLmig6fePQ4j6wGpLsnBVJb',
        'RxR7jp5rQtm2ENuIaWGzDN3exvW3yccVrgzYUYBxnaBcl2OLAtMu0G4XOt20gU0LcTmSFeDaSG8PH3nwJD/4D/8tn/nDj5FnEHw9dTb6Snm7KGBQEaGsAoeO',
        '7OctX3cb9//su7DtA0RpY0kDLRHBOcF7Sb5MExtcmUgJdSb7TnesPGJDO6jrqT15c2E0upSI8R5Tj4nlOpQDZHEPWsyhWY5kWZrQWYtmTcNtLOr7XHP1flqu',
        'RjodPvPUiB/5hV+jbi9AZuhgwRtcFsnDNm/9mlv5IzcdpNw4BXnBRx4+zjDr4oo2VpWoPkGeficQQM7VNopgMgeDAXFrHZd1MNJO02YhOWg7wTmHWEvmCkzb',
        'MKw3qKrkfSoupkGcRPLOIo8eO8m/+Tc/ytt/+Pu5/JqrKcehMeS69HxJE2IEoaoi3/Itb+aZsyf5n791DyHsx7XaTTjGJHqoiQBqjF/F6M4CEGlywGpUA0ZD',
        'Mo7VhtrQnPop9aXZMD4g1QA/WIft0xjnsHmHkM1BnhOdI1qb6n9jIBOisTi13HDNYaxR6Ozh/lMPcc/xIabXQzXRGCpToOpZ0U3+VKeNiX1cy3GmznhkrUbm',
        'l1FxONPGu4oYbCOKafQKMzoArKB1E7gRt6k319A8w5InFqnJUE1IWbTp1uztWUyquHKcXqMGvsVZ0Axf1+StRT7xyHF+7D/+V37g7d9PqzdPCPHLn+5wsSXE',
        'TFzIsrzgr/2l7+HGa67iIx/6DCdOnmVjc0i/VMg6iAieND2N0WJMbNRPmpiaTTiFSo11UFiLmkhdxURR0MYgSzVZj5sSl1ccWWrzjW/+07zng/fymVOKaXeJ',
        'jZhFMosa0+hTHFENB5baXLbSQkNFpY7RcJPbrz1A3logxIhYZRgsw/6I6xbnuOGKQ4g/SWd+H48+POB4H0yrQ6w0SRslb2gGEaJDVVND26iwxTQeP4DkDgar',
        '+BP3ga/I5CqEJWKMRGNQH/B14Mwzx6nG48YZQppstckYG3CO2reQ1j7+4MOP8Ju/9Gu87c/+qaYbufS4L2VE2I4vaEDE8s3f9DV8/ZteT39zkxNPH+eej3yK',
        'j3/yUZ5Y26amINLGq1AH35jRQtQRohUd67B5svYWwJcwdpGqUkKdcgZMEETGqGxx4xV7+D++99u47uaX82vv+wQ6t5dY5KhNSnrjHDQRQwYhxpqbLlvi6FIL',
        'U50BO+Zb3vAy3vbG2zEaqUQJGKI3lHXEqdJ1DnQRzfbwwBNPsu0dtshRV+Fbggmu8dQPpIyiZJ0oknhKphFURmvQCDfddC1HLt/Hu971AWzexkiLGC1RMmpr',
        'Gnpec5I3LNQd65Rkpa5GwGWgXaogvOvdH+WOr3oNV1x/DVUZdozBLs0BvnTf1MSNbDAMGOuY27vC4oEVbnzlrbz5iWO8/30f5uOffIATJ9bZGNaNCN1S5Bmd',
        'Vk47z2llGa5JMqx9YCyBygZqZxmVKdm8kwmH9+/jNXe8gde8/g5uvP0mfuYnfpmnVge4y27Am6b2d4ZopJkmO9QastjnNddfz1yeUQ8V02qz5Bz5aBvjh3hT',
        'g2S4fIHYaTHO5tHxAEEog/L4iVW8SXaGwUpqcrW5CaxB1CbSX/RINFNrOG38gNQJG4M1/vUP/DNueuVN/Nh/+WWqbUF8l2A7aDYHLkOc2Vn0xkyzlifW7hM5',
        'qGAI4nj09Dof+di9HL3+6lnTuks3wIsCQRnTRItGfGNafPDKy7jz6GV8/ZmzPPrwozz+8OOcOLlKjIEQkp7WahJz+3FJHZTGLZ9xZQm1wXtlacFx403X8PLX',
        '3sHR669DjWF7K/D7H/wYZu4g5N2k+prGwTT8f+vACnsyyyuu2UdlMsre5QzGNaPBiDnXYqnVRnTAQC3b4wxrDKYltE2OuJJBFTh2ZovossZk2aZXWjU5mErK',
        'JhZjUGvQ0DjTUTelXgBXcGbtNA9++pP8pb/5V4ia899/8jcZDrcoeocYm3miy8E2KJdMbFVi+ly+mvEJTXoDLxnrfsxH73uIP7Y9Iu90ds0mLm0AXjxh/OQo',
        'qqsAwNzKCq8+uMIdf+Q11MMxw80NBpurbG9sMNjYYtQfMu73qaoKm7l0lYuht7DCnv0HWDqwh+WDB5Esp6o8eSE8+eiT3PfQOjJ3GUEaUXrj2Y+k01mtEMcD',
        'rjza4qrDS9Te0w+O//STv8wzT5/iO/7Y6/n6194A0fD++47xY7/1ETom4/u+9au5/aajlLGiX0a2Yk10rfR92aa4b4ziREGsIWbNTMMq2IiGulnIAcHipMP9',
        '93yYP/at38pf/Zt/nlfc9jJ+4r//DI88OSY6S5k5pJBExbYGYw1BfVr8Y4GqSgmXoWpMeYWowumTa/S3tlnpdYjh0g1w0TjDzcZ2Bh8YVo2fpyvo7D3A3P4D',
        'HAA0RGIIGG00AJNv1zqMa1wYFLxXtAqogrPCw/c/xOY4I7a6jYGsAWPT29RYVrGm4htedxvdTgcbaz720ON85OkhS3OHuOLaq7FWsEWbx1ZLPrNh2d+GucVF',
        'itwQTQcfIn0XG4MrS6OnQVQQFUxo4oysNuF+NLLGeroZBSHEHh99YMh/+ol3QrtFu2O4+vav5qnth6j7CrlFOjm0HGINLrNYFF9VeDVJcEMFpTSObx6nGeN+',
        'yeqZM+w7vJ8vU637F06Ge5HW/+6t0DRoEx+bMAMniTiiSeXK7HccgoKPUxeFibhDIzz9zBm8dYlF6hwY10QcmaSTFYNGpbe4wMHDB3jq7BZrgzG/8YnH2c6X',
        'mJ9f4HSpxLPKqK74yJMDaC1Qu5r7nt7Eh6RPeHKzoqwKxOQILk2xpfF0dwaNNqm/bI5kCf5NU+7QaHTHYHJWbriZM3sv57/+4Qm8tcQwojBCZ+UothuIxkLh',
        'sJmlVeQURU6MgVGMaO6IElNbHQMS2wSNRKmpvDLsp7zfqLrLrvErbP1fPOa4z0WlkPPaNd2l193xvtntiaON5eJge8iZjSGStxLy48yuoArEgAFjLcO65od/',
        '9n24uM0IUNNBuj1ODjz//Bf+kFjX1HXOmSBo0WG1LvnhX/oYmR2ARgIFY1cgZGnxTySVjWBenEmMVBWMkxTuFyA6RWyFap/2vsOYI9ezWXSwnRxnTfKyrUtG',
        'ocLNFYgaMivkztHrdnDOsL21mSL0rIGYhmKaZ6CtxjXaI1ag9nzlyV9eqhvgebhjftZm2wqrJ05xZqMitjtJ0bUTRck0KMMkdKoWyxN9EDNHq9Oi6xyOgAGG',
        'pmBMi1oMPipBIrgOAyOg7ZmsgZ2QatN8AVVD4r55cIKJdTKitclNwoQMbAFSYLqLbFuh1EheK46YVHEmo/RDxihWDN3csZgVdF1G6QPbARRHNFmya3QRgoGY',
        'odoCrbFZ3DHkvcQG/fJ/BDh7ZpONQTKqwspUxjjl/hiZ4upgkv+QSaWWNjeLSsAIOCdURGLQCVkbkQiaN6bRDR4vcZfzuYqktsBYjFVMlnx+NCaBjBGDcTma',
        'dZMZlQ+EekRVRoKNSO7x4ojOk2cZi+0u+4qC5SKnjpH+eExZ1Xgfk727CWAdYmrEGKJzOHKMqRmPq+dlHn1JFP9SrwNFiCFw6vQmG2VMOcHQTH0tKiZNl2VS',
        'pzeW+bpzPspMkrROfD+VJq1lxptcdiSV6e9N07Ls1i1LIjelIZUxGJdknBIyJHokz6j72+TbmxQuJ9Yj6hDQVgftdYgovbzNYt6mneeUsWa9GrFWDRlHT7Rg',
        'MMRgE2Vjxk3bOUuvnVNk2U4S6FeuIOzL+wZQVayzDNbXePLpU2wHTRg8jb1JE0CXgismZLtZnrxMPTp1JpF4t1eaTN/9fH2+XGgMOO05tKmWjDEJytUcDRXR',
        'GMLaKQajVdz8AvXQ422X4sjVWOfweQJ2Vsd9tmvB+xGDqmRU+umgjRjTXKwJBdcUEZN+6dbSKlqXpmAXIwz6xT4CBBhv9zm9tcU4KtgMtXmzyOM0V3gnD8w1',
        'KS9pgVYqOLEYDCYmo6paI7UoUQ2CaWjXgomabFEmeZMamoGfTF1WzGTkISblBseYGmVjwRpCZlOyjHHUZ58mbB9n75GbGc7vI8x38VbI8pygsFmOsUS8r6lj',
        'nWBWo0jQJHiJEYkxoUtUECtEIoUDyZO1u8CXLxT6PNbvVwQQMNzqszXyeFya/j4vHaw0fv6CV6GMUAHjqJQhNkkyn6d3qiTRjTFpGpz6D2nQG4spCkyrhViT',
        'HPDmFsj3rhDaGe3FeXpz82TGIEGTSi6CjQaLYBptBDESvSfWAfU1GkoMNe1MmOs4Ot0WqpdugM9Khosv/QsAAfqbAza3PXXMGqmZPuv1v/s2SH/W0ROIlEQ0',
        'asoBkGb1+0aMj6JBCeeUYLNAbaIk7LiOpkooNR1iSLi+sdgiJxYdolmgWNlH1TlMLRmegLWS7FFKj4nJlNdOs/oat7oQoA5IHTAh2TlarTEaaBlhoddhYWU5',
        'Cee+zOdg8WIjw33Jh2lRGY1rhqUSwjn4/wVC53T23lSIPlAbMKIz/9ZYjIeI0Zmkxs+SSs9nKTWkgWNT7W4SyS13kLfx+QJjW6BBkdIzOLtOLpYQk5nupA0X',
        'JVGlvU8pjs2fyZYxbZJMlNwEFhe6dHpz0wy2SzfAlzH+GYJnoxwzaqwRIUvmWRNVmU5qZLMDW07Mba00aM/57vuqmkIjZj3kZdaXm5mTufm0EpHZLLzYbByT',
        'Jt3aGOFGyQmulQh63iNlhW9Uk1SRYAW1TUC46NTuUUJoYo6awDsqoAQfibUQdIwzgYOHlshaLaqvBFHMV+wGUMVYSz0ccvr0OqM6ntfx7L4D9JzmKdUHapqY',
        'ogsAOjKNJz0HBZoNn5hFhmTmK03C6c4ztJ9Qxi24FmE4It/uI72CYBSxDrGSpJsNd0kmsGtI9X46+auU/OJrYqgIviITz2LhuPq6axCXEjAvDcK+TEEgbQ7M',
        'UNVsD2qq0CilzvHCSTfAJC5IMedg9nGaxLITgK3Tm2OCoug5m0hmMsrYOWWnzhXp/U1zeyixyQxo0Bs0WbS0u+jqNrqxgcmXCNZCqAkmBelZJ1N8PzYWMcTJ',
        'JijRugQ/RkONc0LHWG666kouO3olVT2JdP2K5sI9ywaQmXJXX9oQ6GAwYmvgkxBrVx3/bF3T7g1gZJLYrrtPahLFQZQLl0C7EhplJ1l+5qTfnSi504OYRgBE',
        '1gI3xG+tYhZakLUSlcI2iz4ks4DpjaIe0YjGOsU36Ri0JDNKJsJyy/G6172aottmXDaa5K+EHfBZ9vo5G+CNkw+s4pcBPiwGzp5Z5cyWx2tGhqXWHcc5bU5j',
        'kVRKJDH9OSWJ6LNk7zRRT7qT0G5mbojZBa8TEwgN0/4h/Ubczn9rIxCyKSsgamyMu8APNrFrBW5pD5pZghhsaEQ1xKYNjohGvJaYMMZplRLfY01hoRtrvumr',
        'v5rbX3c7ZRW/bBmgz74PmqHMZI1/thtAkfIln4gpgobI2voGZ7eGVNE21oey61TeFYiGsisHWxuK8i64Bs4LmWt6gXNHwsI5L2IM05Jp56LVJoRDG0/UZmtq',
        'ygCOmjLH/NkTtAnI0gJiCyQku/XUBIdkdkWN1YoQfWrQo2BthtWSW687xDe99evSkK3+CjLG0qbVwQyfdwkkJq77EHfw65dgAyzWUva3ePrJZ9gcjqm0lWwI',
        'p75szSKb6GabILzda1Z3eDwyqd11VxO8y6qoIUycVwLtBCM0e635d5O+ppEUbRdjxDT+j0YkiXYaPhPVJvV6hcOTzS1he/PEplEXUUTrJIDRdOo78dg8Bfit',
        'dDK+4/9r71tj7Lqu87619z7nPoYznBm+xJeihy0nIm0rtlIlipKQtZsYiGtYtnmt2I2DtA0coE2BGk7iOrZHEzd2H4JR9F8A/2jcRpaHdtygCYw6D7IIrBiF',
        'lFqyRnLEUBLJIWeG837c89iPtfpjn3vnDkVJlESKQ81s4HCgIYW5c+9aa6/Ht77vV/4phm4aRpFHTqDNMgNjMLwHSHjhih1AQc86L9Uix4155SUaODcxjR+d',
        'XcSKq4yIekhKcZlojsvJYkpPri5d+pGOFtiL9HO7NYFcxgHCmtYYxQgNoojdrzASQpWgttFRdMMYwBhQXYOQ4Sdv34ncBjx7/gWovmEkzSaYIk0MiSAwQxNj',
        'QGkoV6LOBX691cLb33UY+SYz/ooNE84LoDD7ig5waKaL1rpQFCV8qNGN2CcmUgjW4/EnTuGJ8xlWRIFMNWxSOmoOVKrtSlVGGmLrM5BcRmfzxbm/rNORlTW1',
        'dpG1CM98yRygpxYjAnRSuUg1oCOJajJEcWMsqZb1jYH4BDsGDP7JPQdx7y/+Ah7+4z/Dd777GILsgOmrw1AS2YUUIXiGEYfb9mzHBz/4Ydx79Gdj0bsJ2eBC',
        'ECrKEgp0Yb2NX8YBxo9Vf6nDRLudwbpE12v6hsKMCAuSVGH6+Qv4vz88jbkywKkUohIoJID0IDk7w6yebWSSNTJdqfLvTitTRNbtIEN4XXNBhNc5DbF0HUAI',
        'ayxwVXQSIyCj45qkVmtkVqRBkgDOQFIDShNIobFroA/bjcXgUB/+zWf+Jd79U3fiW9/+Ds6enwQ7DaOAWo0wONTAu+76Cbzvl9+HfT+2H0VZFcqbzP6JgNKy',
        'brczaErOrbPxyznAg4CMAthp+s8t2vaiDWqwEW/6G+YiECKQD3jy757Gqell5KYfrGuVQqMGq7CmEYwIH4isbLoqgtfyd5JKZKO3tuBL26FrDqE4/nd3lyDw',
        'pTwwMdpXADgYDapVjM9pRXTFUQpJCUFsAqpVjmA0QlWH+NIh1ID73nMv3vnut+PZp57GxKnnoBON3fv34ebbb8XOvftAmpDnPeRXsnmMXwRQGmK9orK0iyaV',
        'iV4bv6wDEJEAQr/1ITX34NcnXii9uotIbhjIiIjAGI2LkzM48cMJXHQNcFqvYA4VCwMivEG4A2LrqKtzN6LHQF4VxVVRSj3tyvg96fL8gDupP3flU6mrYxAh',
        'C5H+0MSXonUsUkznUdAmARsdhfSsA7MFpR6SNgBTAkajAMN2dMcAZJlD2tePd/3cPfipn78nXvlS8QT7SBPfJRbYZKlPRaosRVDEQs//3of2zwFCROv72urS',
        '/3HkxEkNCFjkyawkECm+kX5po4CnT53H4xOrsLofRGmEFZAC6w6jBEELQ4dKzZ39mmpkcADb+D32FbqyMiaOKRJVQtfEAcQcv3oH8r766kDOAS7qF8RLolqu',
        'SQx0o4ak2YBq1IAkCgGKMRCVgHQK6BSiOqwXDVDSByQ1WBa4DhK1IhbjEJBnHqvt+OSZh3eVDsEmx/kQKc4sIUh4Urq2/YpdoCOdcProcuY/EYK6YVrGSinY',
        'rMTfPfEMMhugEtXReO8hfyDAxzSFpJO2dCAPnd3e3ogfqiEWr8v1Y3oUH6nw93Fi3NEurtRfVEVaZQw4MVDNGmoDA1C1GsoQ4CFRALDnlhGRWDNU7BWUJEC9',
        'Acceq7mF9C5i9kA0ts76/D8ExkqboaAfvdwQ7PIOcDLajEmSR+fnF7i9Z1D31TTCBs+DWAS1ROHc6TMYf/YFMJprw54O3JgQKUh6UR49BWvs4LiKtLZTB4Qu',
        'Vmeteq30iblSpqlSJemA47yPubyqAUpBaw2VJnDNGvTANtSHBqETA7+awVm7hkkKFDH6IQ7GoAkq0aDEQKd1uNDGwkqG4AMS2tppf1kcGAHtMuj5+UXW2v9t',
        'r22/rAOMjhIDQj9+DE+PPzJxql3qt21rKBbPakO/20QQFoyfeh7nVjxEp1Xng9ZuABXZmEXFXjtXUksIDiQBigWePQgCXU1npRPlu6sukXUZIf57xbGQFuGY',
        '50sAvItvrUljh6dmwCaFSupQKukWyWmSonSuR+w7SrVS92dR3PE1CkhT5G2DhbZHcG5T5vWvpgAmrbhdQhWF/fs79cGnAaFo21ewEjly4qRuEQVm+u5SpiIF',
        'c2/fe0M+gHiHs1NzyFDJHfXEyO6fqrOKVeHpO2qTzoJ9AYSIoKSQQ/kc5EqQKwCXAz4HfAHYAuQykGsDIQdxEUWwuYTiEkpsBAklBqglCFrDk4IIQTF1QXS0',
        'blkmgtnElxDxL17UUQQLhdUySsBS75xi61n/RHgJL2UEBr7balG4XP7/kpPgQzNHBABSrb45M7/8WweG6qqWbuR5QIQrIzi4Iuv27NfBnrlSmRHqCmh03rC1',
        '9ywWxBJc1B3u5PfwANza/IojL6kmBlWaxZFW0QLBwrFATC0C25QBV0pnIhXFY2DoKBFZdYt4DYskAhW4kndaY3xWFYFwWVo457dSn5c5moCs8GpmPoc29M1e',
        'm74iB2i1iCFC/vj491dWwrNLefOOvXVi52UDgwgJ7EOPUUmXMry7BC8vThvkUqiCL2NHiH2lPxZAFKCIATikilE3hFoCbEtSJMpU1CgSCRC9xnLucbHM4Jgh',
        '0IBoEBQkBDjvkZcWQQTWOQTvY1rVgVmwAMFXy+4BEhwYATrCTVFYi7Ist5L/l+3/Ey/lSi0trTy7/44D34cItYj41SzEyMhJmNHWYfuFr0/8j7lV+v0924VB',
        'FcvfRi2ElcZgrYFhAHO+gE8AcHrJChhVhlW1QOEAeBAiiCxSiZfdusCIA0mJNPUYaijsHx7Erl0D6B9IMTzQj1rSQJKmqDX7kCQpbOlgbYm/ePQHeHwqA2G4',
        'B/4Q0aVsC+RlERW9ut2kaogWOKpdMgPBA9aCnQU4g6GAPC+xtDCP/Vs1wEvjf1h4bpUUKf3fP3k3uZETYkbjNf4qNsJOPsgA0OyjP5qamv3MTdsHG8P9RvyG',
        '1FOI2BlTb+D2W2/G7icvYmmxAAcCoWJiprVaQEKctiJ4CDlQsCAfjZ/ZVcbPMOTQbyxu2jGIgYbDe9/zs7jvyFEgTZGkBsaYSuDdQJlapB9kQbOhkak/wmNf',
        '/yGUqhRcKiU8JQCs76ZdVLE3d+WOgoBcgISK198WIBsXW0AC5z1ssXUDvFT0Nxoyv+L11NRS1lDytV5bflUOMDo6ymNjolsfoLMjXz93fK6d/NqOAfEbd49Y',
        'oEhj/4Fd2LunjsnCYbGwUJRUOTjWBLerKSkCg+Bi18a7ONQShlCc9BotGB5sYPfQNiR+AbffvAe733IQq6sV9231rjOAIAz42MMvPbCyHAAklTwqICGAWEOs',
        '64aiDg6pM4VWIeb/cB7EDhxywObQ3oIpRHVLY1CUdsvaX7oZGObaibHOj33uY/vPjo2JbrUovCZirAgcEkpT89D5yXm/uOKV0bRBi2GC9wGpBm7etxP9dQOw',
        'A9toRHBFfGyV3gQPhM601kX2ha7ivETtYgDLhcPzZydQFB42b6Noe3DwVYT21SwgdDlEqWrHLmS+oj+s4BEikCqdYWfBNu7siisB64DSQWwBsWVUdrElYPMY',
        '/X0Z27QKYGE4Z7cugMtHfyyseHV+ct43k/pDgNCl4LdXtRQ/ShRvgQ/vferzD5/7xvTy8Me394mHwMhGdP2ixJOP/QOKrIHSJ7AhB4KDrqio4nSwQm0i7s+i',
        'SnmYSzA7EFxsYwqDPVBaHekU6wOYn23DlxaU1Ht69+uraamGamUWAKWjQEVnaCa9NE2d70dyLcBDxIG5SoG8A0IJIQ/WDK0CFBwU1SA+g6puli2O/3V7j356',
        'OTFFnj/8+x+/eXxsTHSLKLwuWpTxYxCI0NCfL31hYmruQ8N9A7UdA4n4IBumFuiA4GZnF3DyB8/hyckcc+0ALmNkD2QARRHizL4aavlIzNO5CYirpQBea58S',
        'gUmBlYIFYWZhESFvQ9caEM8vuVbIgeOElzrkP52NM9/Tp65+FFeDM4k/mzxXt1HUCxPVkRvoQFI0vHUV8G7rrEV/ktllp85PrmSD29MRiND4FfQJXjGAjBLx',
        '2HGoT71/8DlXll+5sGhUCCFsrEqYoITx5NOn8MyCxUWr4akOiAEsQzILWS3BKxkky0BFDipLUJFDFXnk0OFohFKRAZEosAC5t8i9xUqeYXFlCda7ro7Zy+kg',
        'lzbqfcXuJkeYJldtVeaY9hQOlDsgs6B2CbQtkFtQZoHCATYA1scnEJg1ityjyMObl9P8tWtPhwuLRnlXfOVT77/pubHjUKMv0fp81cRYrWPgERG173F8afL0',
        'ZGugseOtt+wWdv76kwvE6G+wMDONR//fs1gMjYr+kIE0qqOoEMHICAHsHNjaSqyaoZVAVAWHpshM2KVAF0EIAMQhzwBfemilX40gchei0ZWA57hgARcAj1hL',
        'eF8t38cFHXGyJtZRffFGQRGhkIA8d13w3lb0BxIjfOaimKmpi6f2vvXAl0dEVAvgq8cMRySHxkS1WpR9+VuTv3luOv+r7c06D/YlyoW41H29Pg4BoDVw5swE',
        'fjTZRkEDQI1BqUAMAUkCCZG4NiUFcQ24rA22BYh81OWiCHojYTBX4DdBnPKKiemJ8zBaQ6X1LnWKvAwSUake8WrSgDZQKgVciBWJjkvsTAJK6h3FjQqAF/N7',
        'Fl7LxrQCi4ULOYrcwZcWSGpVPbP5boNqNwiJJiysOj47XSitwm9+8m7KxsZEo0V8VakRWy0KYyK6RfTXDz5y7qEzc9s+3Ui9N8YY7kxfr9cEOAjOPn8Gq1kB',
        'SoegoGM3Jk3BVYeHrUfuPIg0VNIP42uAOAStKn4fDy0e5EoEl/XApQGtCCmAgwcPoratH/YVhiEsUWwv7h8TlDYAopSpaF2lRQlI1aDZIYmSBOCO0LVIzPlZ',
        'ukrvyjOMz6FIUHiGdQ46ra8rWTbT4Up3oXTen501Jl9deejBjx3868pGwzXhBm0BPDYm+rbb8Nk/Pz15X8Ps/Om37uUgQvq6fQgU0ZjLK9FooRhCGlypw9S2',
        'NZAmCULpUK5moODArojq7C4Orqo2PJQA2gRI0FFBHR6JceirMfbsqOMdP31P3N11/vIFsEi3BrDWdcssolhPsAJQrwFpAiQKMIRt9QRDzTr66ilADkVZYmlp',
        'CVlu4RzDex9TJhugfYpdOweQNGvwtkCybQBhk0Kio9gIhxdmyEzPXPzb999x4LN3jom+0tTntQlkEMn4OOTuu8nVGvLRc5OLM2cuem1UvK3XAe3fqIcBrRT6',
        '+/qRCCGpxO66KTcpqDSFqSeQBAiawMYgaAXWVMGgS4jP4MsVhDIDfImEPFJVQvsZ3Lxb4/4H7see2++AK6rof5nXIpVuWNFuI1tdicsqHd5Qo6GaDei+BqSu',
        'wYlElEY9AWsVGSO0iXoBWoFBYOiuJln8fQRCCkoZcJFdn/d7AzzCgFHgMxe9nphanNmW1D56993kxsd7iZyuETv06CjxsTHRn/kAnf2D4+c/fGYq+8vUNM2+',
        'HSlbL28480akFyccvutO7P4/T2Jxfhq6sR1ImmBKwase2fIcQAEkNhakocLasECXDuJzKJ+BbAbYEr6YA6ONwR1N/KN7DuHYP/s43vKOd8O6cEXhNq4NlzBS',
        'A5jgFcWor6JDNBKNRrOBMuRYXp3HimckXAnbMcOHECVVWaBYxVatCGzwmFtYwvIqoWyvom8zpj4St0gvzDucmcqsFvfhT9+/+9yxMdGjrStPfV4XPfrxFoWR',
        'E2J+7yj9zRfHJj5xelI/ohTCnsFE3BuMFSIilDbglre9Bf/qk/fjW//re3j8mQuYzQCkg2BloNErFJdDXDUZLnP45WUgXwFcG4BFvQbcdmA7fubIe/AzP/9z',
        'eNvhu5A26ihLv8YO/XJ6BMxo9vdj787teGa2AMNF+VQWMByIAvqoiR31JiwbTOQ5rHdgpmouIGtrl4GhJEDYgr2HhBLLmcXMCmO1aGMHbS5AnFTGP73o+PRk',
        'qYPLP/H51oG/GTkhZvQoebyR+gCjR8mPnBDz+aP0jS+Ond92elJ/VUT4pqEUjt/YNWIC4FzA4XcdxqGfuA3nTj+PJ546jSeeeQ4XLs5jedkhiAIHgnPLUFJC',
        'U4CpOaS7CwwNDWF411twxx234+3vfCcO3nYrBvfsQmCgLBllEXV2r6wgZzT66jj6j+/D46f+FO2wDPIEURrBaGhh5PkKpn0G0gQuHch5KI5EXZ0iWLNAB4Zi',
        'C7YFjPcIziJNGa5oI6n3bbpBb6IhUwtWnpsK2mbLv/GFB27+xusx/qsiE955AV8cO/8vklrfV2+7KZV9u1Lx4Y2f0gsLasqjL4nkUtZ7tLMSRVGi9FLh3yIt',
        'uFYKSimYRKHZ14fmtgaUivllaQXW+S5H52txZ4Lgz45/G9/41newlDdRYABl0gD19YHqNYhWXelVFQJUQLWmWW18eQfYHIpLhLINsm1oybFnyOCX3/uTeODX',
        '/zl0rbkO6fpmPkaDL8xaem7Sks/bv/G5B/Z/9fUaP65WA6HzQv5gbOIBMs3/9mN7G7WDu0wQKM0sb+jns0bxH3n2ldLoBO/e1yG9cBxmcOAuue3rZVqoljJQ',
        'I49nnxrHj546jenpBcy2HaYX2lhoB2Q2AKwipbn3QGBopSKzMwQaAg2HmgloJILtfQp79+3AzuEGjv7S+3DTrT8OZ/2bmhFCJLY6CRzOzXh9Ziqz3uW/9oXW',
        'gUeuhvHjanbQ1pzg7C+Ibj6yb/fATTfvgk8TbbyX6xak5AompkS4Js1EAVCraWgTW6zeA3mWoywtvA9rOmOV8ymK9OisIvmuIoLWGsZopLUUtXoKrYDSAi74',
        'ihzlTYzvMQTrvD87S+bC9PKUcP4rnz928OTVMv6r/qmvpUMv3Eqq72vDOwbv2z/oeHgghQ+k4oBnc3UtpCN+V90sHW3gXp8jerFEWe8KZ8dRujSOb2IuIKlE',
        'CY0WXli2mFhM1Nzs4vfq0v7V327d8vzVNP5rEvY6Cwh/+NhjycyZm/+9McnvHNzTxN4h8kZr7VkIAmxaLicRyGv9oN7k6Q4IMIrEhxAmF8RMTGdwrnxo1y0T',
        'n/3k3Xe7V1pu2RAOAAAjI6I6HCxf+pPpXwyivrJzePDQnu0eO/pNACkVNrsjbJ11cmpaE0g4zK14PbVkMDu3+DTBfupzH9n/vy+1qQ3vAB2e5rExqFaLwn/+',
        '2g/6iub+31WK/u3ePYPbdvZ5DPYbL7HTR7LlCJuTvCpqgwsAXlr1eradYHJ6YVVE/kttm/8Pv/1Le9sjIyfM6OiRcHmxtg3tAPEcGxN9vLq2/uP/nHibdbXP',
        'aI2P790znAz3OWzvM14pUoFFddgHt5zhzR3tI9qDmFl4qR3MfNtgcnree8Yf10z55d/94IG/v9R2cA1nSG/Eb05jx+NtAAD/6dvTdxVe/Wut5KO7dg1vG+oT',
        '9NeDNOsmAKSYRfEl4ixbTnFjGjvWiPigI7kS56VXy7lSC23CzMzCamA5XjfyX3/n/j0/iOnOCTP64JHwanE9G9cBemqDQ4dAHUf48jenbvNQHwPkgUa9dmjn',
        'cD/664JGEtCsaa8jsE1VSkPUK8y4RYqDDQfQp16DB0QpCBFxCIK8DCZzGisFYW5hBVlWPgOihw3Sh//dRwaf6zRQxsch1yLX3xAO8FKO8IePSTJ7dube4MIH',
        'ofR7Ey2Hh4eH0NcwaCSC1DCMEiQabLTiNb7brWthY8AUpDtUDCxkvWjPBOsVCqewmnvMz8/DM40zy18axX/6Vp77Xqt12F4vw7+uDrDmCCMKR46o0aNHfc/g',
        'Sn3pm9OHHdQ9EH8vCb1DKdySJma40WyiXkthjILRKjKeb/nAdU91IrEFw3tGWVpkWQbr/AIHOQOlniDoRzWF73/2I3ueop493ZETJwxOHuHrYfgbwgF6O0bH',
        'xqDu3HWSep2hc770J0s7vF0+IGwOePL7AewkUUNEaEDEyBZP2vUyHgGRZ+YCCvMKehaap7ROzjQTf/7TH9g/++Jh6Qnz9MwROd4CX6vOzg3oAOudYURAOAl1',
        'aAbSusZdgK1zbc/YmOjxXSAcAY/GyY9stN3iG0H8jh4E6NBx0PiuS1/zyS0ru67nCC7Vmh4/BnkwKtJttSq2ztbZOltn62ydrbN1Nt75/8OFWcUkN2TfAAAA',
        'AElFTkSuQmCC',
      ].join(''),
    });

    const brandCss = `
      :root {
        --heluo-brand-accent: #2563eb;
      }
      .heluo-brand-name {
        display: inline-flex;
        align-items: baseline;
        gap: 0.16em;
        white-space: nowrap;
        font-weight: 700;
      }
      .heluo-brand-name-suffix {
        font-size: 0.72em;
        font-weight: 600;
      }
    `;

    /**
     * 小原办公清单。`start_url` 与 `scope` 取宿主清单所在的应用根（上游写的是 `./`）：浏览器只能按绝对地址
     * 解析 data: 清单里的相对引用，解析成绝对地址后，从任何路由安装都从应用根启动，与宿主清单一致；
     * 拿不到应用根时省略这两项，浏览器取当前页面。
     */
    function manifestDataUri(appRoot) {
      const webApp = {
        name: PRODUCT_NAME,
        short_name: PRODUCT_NAME,
        display: 'standalone',
        background_color: '#FFFFFF',
        theme_color: '#2563EB',
        icons: [{ ...PRODUCT_ICON, purpose: 'any' }],
        ...(appRoot ? { start_url: appRoot, scope: appRoot } : {}),
      };
      return 'data:application/manifest+json,' + encodeURIComponent(JSON.stringify(webApp));
    }

    // §2 页面身份：标题、图标链接、Web 应用清单与安装名
    function ensureStyle(doc) {
      if (!doc || doc.getElementById(STYLE_ID)) return null;
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = brandCss;
      (doc.head || doc.documentElement).appendChild(style);
      return () => style.remove();
    }

    function isRestorerMap(restorers) {
      return Boolean(
        restorers &&
          typeof restorers.set === 'function' &&
          typeof restorers.has === 'function' &&
          typeof restorers.delete === 'function',
      );
    }

    function pruneDisconnectedRestorers(restorers) {
      if (!isRestorerMap(restorers)) return;
      for (const [node] of restorers) {
        if (node && node !== 'title' && node.isConnected === false) {
          restorers.delete(node);
        }
      }
    }

    function syncTitle(doc, restorers) {
      if (!doc) return;
      if (!doc.title || DEEPSEEK_RE.test(doc.title)) {
        const prevTitle = doc.title;
        if (prevTitle !== PRODUCT_NAME) {
          if (isRestorerMap(restorers) && !restorers.has('title')) {
            restorers.set('title', () => {
              if (doc.title === PRODUCT_NAME) doc.title = prevTitle;
            });
          }
          doc.title = PRODUCT_NAME;
        }
      }
    }

    /** 按 rel 词元判定一条链接是哪一类：图标类、manifest，或与页面身份无关。 */
    function linkKind(rel) {
      const tokens = String(rel ?? '')
        .toLowerCase()
        .split(/\s+/);
      if (tokens.includes('manifest')) return 'manifest';
      if (tokens.includes('icon') || tokens.includes('apple-touch-icon')) return 'icon';
      return null;
    }

    /** 一类链接接成什么：图标类接小原办公主图标，manifest 接小原办公清单。 */
    function linkTakeover(kind, appRoot = null) {
      if (kind === 'manifest') return { href: manifestDataUri(appRoot) };
      return { href: PRODUCT_ICON.src, type: PRODUCT_ICON.type };
    }

    /** 文档 → 最近一次按宿主清单地址算出的应用根；只缓存解析成功的结果。 */
    const appRootByDocument = new WeakMap();

    /**
     * 宿主清单链接相对文档解析后所在的目录。应用根跟着宿主清单的地址走：链接已被接管（指向小原办公清单的
     * `data:` 地址）时沿用接管那一刻算出的值，链接换成别的地址时重算，地址失效时作废。
     * 文档没有地址或链接地址无法解析时为 null。
     */
    function appRootOf(doc, link) {
      const href = link?.getAttribute?.('href');
      if (typeof href === 'string' && /^data:/iu.test(href)) return appRootByDocument.get(doc) ?? null;
      let root = null;
      try {
        if (typeof href === 'string' && href !== '' && typeof doc.baseURI === 'string') {
          root = new URL('./', new URL(href, doc.baseURI)).href;
        }
      } catch (error) {
        // 只吞 URL 解析失败（`new URL` 对非法地址抛 TypeError），其余错误照常暴露。
        if (error?.name !== 'TypeError') throw error;
      }
      // 宿主清单地址失效时连同先前的应用根一并作废：之后链接已是 data: 地址，不会把过期的根写回清单。
      if (root !== null) appRootByDocument.set(doc, root);
      else appRootByDocument.delete(doc);
      return root;
    }

    /** 承载安装身份的 `meta`：iOS 主屏标题与应用名，接成「小原办公」。 */
    const APP_TITLE_METAS = Object.freeze(['apple-mobile-web-app-title', 'application-name']);
    const metaTakeover = (name) => (APP_TITLE_METAS.includes(String(name ?? '').toLowerCase()) ? PRODUCT_NAME : null);

    /** 节点 → 卸载时写回的宿主原值（按属性）。 */
    const hostValues = new WeakMap();
    /** 节点 → 本插件最近一次写入的值（按属性）。 */
    const ownValues = new WeakMap();

    /**
     * 记下节点各属性的宿主原值并交给还原器，之后调用方直接改写这些属性。`own` 是本插件即将写入的值。
     * 再次接管时，与上次写入值不同的当前值是宿主后来写入的新值，取代先前记下的原值。
     * 卸载时只还原当前值仍是本插件写入值的属性：宿主在最后一次同步之后改过的，保留宿主的值。
     */
    function preserveForRestore(node, own, restorers) {
      let saved = hostValues.get(node);
      const mine = ownValues.get(node) ?? new Map();
      if (saved === undefined) {
        saved = new Map(Object.keys(own).map((name) => [name, node.getAttribute?.(name) ?? null]));
        hostValues.set(node, saved);
      } else {
        for (const name of Object.keys(own)) {
          const current = node.getAttribute?.(name) ?? null;
          if (current !== mine.get(name)) saved.set(name, current);
        }
      }
      for (const [name, value] of Object.entries(own)) mine.set(name, value);
      ownValues.set(node, mine);
      if (!isRestorerMap(restorers) || restorers.has(node)) return;
      restorers.set(node, () => {
        for (const [name, value] of saved) {
          if ((node.getAttribute?.(name) ?? null) !== mine.get(name)) continue;
          if (value === null) node.removeAttribute?.(name);
          else node.setAttribute?.(name, value);
        }
        node.removeAttribute?.(BRANDED_ATTR);
        hostValues.delete(node);
        ownValues.delete(node);
      });
    }

    function syncHead(doc, restorers) {
      const head = doc?.head;
      if (!head || typeof head.querySelectorAll !== 'function') return;
      let iconTaken = false;
      for (const link of [...head.querySelectorAll('link')]) {
        const kind = linkKind(link.getAttribute?.('rel'));
        if (kind === null) continue;
        // 应用根要在改写链接之前读：改写之后链接指向的已是小原办公清单。
        const takeover = linkTakeover(kind, kind === 'manifest' ? appRootOf(doc, link) : null);
        if (kind === 'icon') iconTaken = true;
        // 宿主动了已接管链接的任一属性（href 或图标的 type）都要重新同步。
        const unchanged =
          link.getAttribute?.(BRANDED_ATTR) === '1' &&
          link.getAttribute?.('href') === takeover.href &&
          (kind !== 'icon' || link.getAttribute?.('type') === takeover.type);
        if (unchanged) continue;
        preserveForRestore(link, kind === 'icon' ? { href: takeover.href, type: takeover.type } : { href: takeover.href }, restorers);
        if (kind === 'icon') link.setAttribute?.('type', takeover.type);
        link.setAttribute?.('href', takeover.href);
        link.setAttribute?.(BRANDED_ATTR, '1');
      }
      for (const meta of [...head.querySelectorAll('meta')]) {
        const content = metaTakeover(meta.getAttribute?.('name'));
        if (content === null) continue;
        if (meta.getAttribute?.(BRANDED_ATTR) === '1' && meta.getAttribute?.('content') === content) continue;
        preserveForRestore(meta, { content }, restorers);
        meta.setAttribute?.('content', content);
        meta.setAttribute?.(BRANDED_ATTR, '1');
      }
      if (iconTaken || typeof doc.createElement !== 'function') return;
      // 宿主没有图标链接时补一条，供标签页与快捷方式使用。
      const link = doc.createElement('link');
      link.setAttribute('rel', 'icon');
      link.setAttribute('type', PRODUCT_ICON.type);
      link.setAttribute('href', PRODUCT_ICON.src);
      link.setAttribute(BRANDED_ATTR, '1');
      head.appendChild(link);
      if (isRestorerMap(restorers)) restorers.set(link, () => link.remove?.());
    }

    function applyBranding(doc, restorers) {
      if (!doc) return;
      pruneDisconnectedRestorers(restorers);
      syncTitle(doc, restorers);
      syncHead(doc, restorers);
    }

    function applyPageIdentity(ctx) {
      const doc = document;
      const restorers = new Map();
      let disposeStyle = null;
      let rafId = null;
      let disposed = false;

      const schedule = () => {
        if (disposed || rafId !== null) return;
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            if (!disposed) applyBranding(doc, restorers);
          });
        } else {
          rafId = 1;
          Promise.resolve().then(() => {
            rafId = null;
            if (!disposed) applyBranding(doc, restorers);
          });
        }
      };

      const start = () => {
        disposeStyle = ensureStyle(doc);
        applyBranding(doc, restorers);
        const observer =
          typeof MutationObserver === 'function'
            ? new MutationObserver(() => schedule())
            : null;
        // 只观察 head：标题与链接都在这里；对话正文每帧都在变，与页面身份无关。
        // 连属性一起看：宿主复用同一个节点、只改 href 或 content 时也要重新同步；
        // 写入前先比对原值，自己触发的通知不会再产生写入，不会成环。
        observer?.observe(doc.head ?? doc.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['href', 'content', 'rel', 'type'],
        });
        return () => {
          disposed = true;
          if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          rafId = null;
          observer?.disconnect();
          const fns = [...restorers.values()];
          restorers.clear();
          while (fns.length > 0) {
            try {
              fns.pop()();
            } catch {
              // 卸载时的尽力还原：单条还原器失败不拦住其余还原。
            }
          }
          disposeStyle?.();
        };
      };

      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => start(), 'forge-brand: page identity');
      } else {
        start();
      }
    }

    // §3 品牌位占位：上游声明的三个 single 槽
    const inject = ['slots'];

    /**
     * 遮蔽优先级。single 槽按 priority 升序渲染第一个，缺省为 0，同一优先级重复注册会直接抛错。
     * 取小于 0 的值，上游官方占位（`@deepseek-ai/dsh-client-ui-brand-official`，缺省优先级）
     * 即使仍在组合里，也是被遮蔽而不是让本插件激活失败。
     */
    const SEAT_PRIORITY = -10;

    function ProductBrandMark({ size = 24, className } = {}) {
      return h('img', {
        src: PRODUCT_ICON.src,
        alt: '',
        'aria-hidden': 'true',
        width: size,
        height: size,
        className,
        draggable: false,
        style: { objectFit: 'contain' },
      });
    }

    /** `sidebar.brand.mark`：宿主传 `{ size }`，展开态与折叠态渲染的是同一个槽。 */
    function SidebarBrandMark({ size } = {}) {
      return h(ProductBrandMark, { size });
    }

    /** `sidebar.brand.name`：宿主不传值，容器已给好 24px 行高与 18px 字号。 */
    function SidebarBrandName() {
      return h(
        'span',
        { className: 'heluo-brand-name', role: 'img', 'aria-label': PRODUCT_NAME, title: PRODUCT_NAME },
        h('span', null, PRODUCT_NAME_STEM),
        h('span', { className: 'heluo-brand-name-suffix' }, PRODUCT_NAME_SUFFIX),
      );
    }

    /** `conversation.hero.brand.mark`：宿主传 `{ size, className }`，类名维持品牌位的几何与悬停动效。 */
    function HeroBrandMark({ size, className } = {}) {
      return h(ProductBrandMark, { size, className });
    }

    /** 已报告过的席位注册失败：同步路径上内外两层都会遇到同一个错误，只报一次。 */
    const reportedSeatFailures = new WeakSet();

    /**
     * 把席位注册失败的原因留在控制台，再原样抛出。宿主照常回滚该效果的安装，
     * 其余席位与页面身份不受影响。声明稍后才到时，注册发生在最初那次调用返回之后，
     * 只有在回调内部报告才能看到原因。
     */
    function reportSeatFailure(error) {
      if (error !== null && typeof error === 'object') {
        if (reportedSeatFailures.has(error)) return;
        reportedSeatFailures.add(error);
      }
      console.warn(`${PLUGIN_ID}: brand seat not taken (${error?.message ?? error})`);
    }

    /**
     * 每个位都经 `slots.inject` 等宿主声明该槽之后再注册。侧栏两个位成对注册：生成器效果是事务安装，
     * 一个占不上就两个都不占，侧栏不会出现一半小原办公一半上游。某一位冲突只影响它自己。
     */
    function registerBrandSeats(slots) {
      const seats = [
        () =>
          slots.inject('sidebar.brand.mark', () =>
            slots.inject(
              'sidebar.brand.name',
              function* () {
                try {
                  yield slots.register({ name: 'sidebar.brand.mark', priority: SEAT_PRIORITY }, SidebarBrandMark);
                  yield slots.register({ name: 'sidebar.brand.name', priority: SEAT_PRIORITY }, SidebarBrandName);
                } catch (error) {
                  reportSeatFailure(error);
                  throw error;
                }
              },
            ),
          ),
        () =>
          slots.inject('conversation.hero.brand.mark', () => {
            try {
              return slots.register({ name: 'conversation.hero.brand.mark', priority: SEAT_PRIORITY }, HeroBrandMark);
            } catch (error) {
              reportSeatFailure(error);
              throw error;
            }
          }),
      ];
      for (const register of seats) {
        try {
          register();
        } catch (error) {
          // 走到这里说明宿主在这次调用里就同步执行了回调：品牌位注册失败不能让整个插件激活失败。
          reportSeatFailure(error);
        }
      }
    }

    // §4 装配
    function apply(ctx) {
      if (typeof ctx?.slots?.inject === 'function') registerBrandSeats(ctx.slots);
      if (typeof document !== 'undefined') applyPageIdentity(ctx);
    }

    return {
      name: 'forge-brand',
      inject,
      apply,
      __test__: { applyBranding, linkKind, linkTakeover, metaTakeover, manifestDataUri },
    };
  },
});
