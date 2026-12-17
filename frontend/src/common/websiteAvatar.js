const websiteAvatar = (value) => {
    if (typeof value !== 'string') return {};
    if (/^(pokemon|character|anilist)-[1-9][0-9]*$/.test(value)) {
        return { backgroundImage: `url('/account/avatar-image/${value}')`, backgroundSize: 'cover', backgroundPosition: 'center' };
    }
    if (!/^(classic|anime)-(?:[0-9]|1[0-5])$/.test(value)) return {};
    const [set, cell] = value.split('-');
    const index = Number(cell);
    return { backgroundImage: `url('/account-assets/avatars-${set}.png')`, backgroundSize: '400% 400%',
        backgroundPosition: `${(index % 4) * 100 / 3}% ${Math.floor(index / 4) * 100 / 3}%` };
};
module.exports = websiteAvatar;
